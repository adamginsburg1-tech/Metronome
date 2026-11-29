/*
 * Onset detection for the timing feedback (D-051): finds the moment each drum stroke, clap or
 * click starts in a stream of microphone samples.
 *
 * The detector works on short hops (about 0.7 ms): the signal is high-passed (room rumble and
 * DC off), its energy per hop is compared with a slowly following noise floor and with the few
 * hops just before it, and a stroke is reported at the first hop that jumps. Strokes closer
 * together than the refractory time (60 ms by default) count as one. The class is one
 * dependency-free piece so the same source runs in the page (as a fallback) and, as text, inside
 * an AudioWorklet.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PocketOnset = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** [hop energy gate, rise over the noise floor] — how loud and how sudden a stroke must be. */
  const SENSITIVITY = Object.freeze({
    low: Object.freeze({ gate: 0.05, floorRatio: 8 }),
    medium: Object.freeze({ gate: 0.025, floorRatio: 5 }),
    high: Object.freeze({ gate: 0.01, floorRatio: 3 }),
  });

  class OnsetDetector {
    /**
     * @param sampleRate Hz
     * @param options { sensitivity: "low" | "medium" | "high", refractory: seconds, warmup: seconds }
     */
    constructor(sampleRate, options = {}) {
      this.sampleRate = sampleRate;
      this.hop = Math.max(16, Math.round(sampleRate / 1500));
      this.refractory = options.refractory === undefined ? 0.06 : options.refractory;
      this.warmupFrames = Math.round((options.warmup === undefined ? 0.3 : options.warmup) * sampleRate);
      this.setSensitivity(options.sensitivity || "medium");
      this.hp = Math.exp((-2 * Math.PI * 150) / sampleRate); // one-pole high-pass, about 150 Hz
      this.xPrev = 0;
      this.yPrev = 0;
      this.acc = 0;            // energy in the hop being filled
      this.fill = 0;           // samples in the hop being filled
      this.frame = 0;          // absolute index of the next sample
      this.firstFrame = null;  // where the stream started: the warm-up counts from here
      this.floor = 1e-5;       // slowly following noise floor
      this.smooth = 0;         // energy smoothed over ~7 ms, so periodic hum does not look like a series of strokes
      this.history = [0, 0, 0];
      this.quietUntil = 0;     // frame before which no new stroke is reported
      this.pending = null;     // a stroke whose peak is still being measured
      this.level = 0;          // latest hop energy, for a level meter
    }

    setSensitivity(name) {
      const s = SENSITIVITY[name] || SENSITIVITY.medium;
      this.gate = s.gate;
      this.floorRatio = s.floorRatio;
    }

    /**
     * Feed the next samples. `startFrame` is the stream position of block[0] (any steady
     * counter, e.g. the audio context's frame count); reported frames use the same counter.
     * Returns [{ frame, strength }] for strokes finished in this block (a stroke is reported a few
     * hops after it starts, once its loudest point is known).
     */
    process(block, startFrame) {
      if (startFrame !== undefined) {
        if (this.firstFrame === null) this.firstFrame = startFrame;
        this.frame = startFrame;
      }
      const out = [];
      const hop = this.hop;
      for (let i = 0; i < block.length; i++) {
        const x = block[i];
        const y = x - this.xPrev + this.hp * this.yPrev;
        this.xPrev = x;
        this.yPrev = y;
        this.acc += y * y;
        this.frame++;
        if (++this.fill < hop) continue;
        const e = Math.sqrt(this.acc / hop);
        this.acc = 0;
        this.fill = 0;
        this.step(e, this.frame - hop, out);
      }
      return out;
    }

    step(e, hopStart, out) {
      this.level = e;
      const prev = (this.history[0] + this.history[1] + this.history[2]) / 3;
      this.history[0] = this.history[1];
      this.history[1] = this.history[2];
      this.history[2] = e;
      if (this.pending) {
        this.pending.peak = Math.max(this.pending.peak, e);
        if (--this.pending.hops <= 0) {
          out.push({ frame: this.pending.frame, strength: this.pending.peak });
          this.pending = null;
        }
        return;
      }
      if (hopStart < this.quietUntil) return;   // inside the refractory time: no floor update either
      if (hopStart >= (this.firstFrame || 0) + this.warmupFrames && e > this.gate && e > this.floorRatio * this.floor && e > 2.2 * prev + 1e-4) {
        this.pending = { frame: hopStart, peak: e, hops: 5 };
        this.quietUntil = hopStart + Math.round(this.refractory * this.sampleRate);
        return;
      }
      this.smooth += (e - this.smooth) * 0.1;
      this.floor += (this.smooth - this.floor) * (this.smooth < this.floor ? 0.1 : 0.002);
      if (this.floor < 1e-5) this.floor = 1e-5;
    }

    /** Strokes still being measured when the stream ends. */
    flush() {
      if (!this.pending) return [];
      const out = [{ frame: this.pending.frame, strength: this.pending.peak }];
      this.pending = null;
      return out;
    }
  }

  /** Whole recording at once (tests, offline analysis): [{ time, strength }] in seconds. */
  function detectOnsets(samples, sampleRate, options = {}) {
    const d = new OnsetDetector(sampleRate, options);
    const out = [];
    for (let i = 0; i < samples.length; i += 128) {
      for (const o of d.process(samples.subarray(i, Math.min(samples.length, i + 128)), i)) out.push(o);
    }
    for (const o of d.flush()) out.push(o);
    return out.map((o) => ({ time: o.frame / sampleRate, strength: o.strength }));
  }

  /**
   * Source text of an AudioWorklet module that runs the detector inside the audio thread and posts
   * { type: "onset", time, strength } (context seconds) and { type: "level", level } messages.
   */
  function workletSource() {
    return `
${OnsetDetector.toString()}
const SENSITIVITY = ${JSON.stringify(SENSITIVITY)};
class PocketOnsetProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.det = new OnsetDetector(sampleRate, o);
    this.blocks = 0;
    this.port.onmessage = (e) => { if (e.data && e.data.sensitivity) this.det.setSensitivity(e.data.sensitivity); };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (const s of this.det.process(ch, currentFrame)) this.port.postMessage({ type: "onset", time: s.frame / sampleRate, strength: s.strength });
    if (++this.blocks % 8 === 0) this.port.postMessage({ type: "level", level: this.det.level });
    return true;
  }
}
registerProcessor("pocket-onset", PocketOnsetProcessor);
`;
  }

  return { OnsetDetector, detectOnsets, workletSource, SENSITIVITY };
});
