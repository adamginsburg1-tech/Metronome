"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const O = require("../src/onset.js");

const SR = 48000;

/** Deterministic noise in -1..1. */
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2147483648 - 1; }; }

/** A stroke: a short noise burst with a fast decay, like a rim click or a drum head. */
function recording(seconds, strokes, { noise = 0.002, seed = 7, ring = 0.03 } = {}) {
  const out = new Float32Array(Math.round(seconds * SR));
  const r = rng(seed);
  for (let i = 0; i < out.length; i++) out[i] = noise * r();
  for (const { t, amp } of strokes) {
    const start = Math.round(t * SR);
    for (let i = 0; i < ring * SR && start + i < out.length; i++) out[start + i] += amp * r() * Math.exp(-i / (0.006 * SR));
  }
  return out;
}

const times = (found) => found.map((o) => o.time);

test("finds each stroke within 2 ms", () => {
  const strokes = [0.5, 1.0, 1.5, 2.0, 2.5, 3.0].map((t) => ({ t, amp: 0.5 }));
  const found = O.detectOnsets(recording(3.5, strokes), SR);
  assert.equal(found.length, 6);
  found.forEach((o, i) => assert.ok(Math.abs(o.time - strokes[i].t) < 0.002, `stroke ${i}: ${o.time} vs ${strokes[i].t}`));
});

test("finds strokes of very different loudness", () => {
  const strokes = [{ t: 0.5, amp: 0.8 }, { t: 1.0, amp: 0.12 }, { t: 1.5, amp: 0.4 }, { t: 2.0, amp: 0.06 }];
  const found = O.detectOnsets(recording(2.5, strokes), SR);
  assert.equal(found.length, 4);
  assert.ok(found[0].strength > found[1].strength && found[2].strength > found[3].strength, "strength follows loudness");
});

test("two strokes 80 ms apart are both found; 40 ms apart count once", () => {
  const close = O.detectOnsets(recording(2, [{ t: 0.5, amp: 0.5 }, { t: 0.58, amp: 0.5 }]), SR);
  assert.equal(close.length, 2);
  assert.ok(Math.abs(close[1].time - close[0].time - 0.08) < 0.003);
  const flam = O.detectOnsets(recording(2, [{ t: 0.5, amp: 0.5 }, { t: 0.54, amp: 0.5 }]), SR);
  assert.equal(flam.length, 1, "inside the refractory time");
  const quick = O.detectOnsets(recording(2, [{ t: 0.5, amp: 0.5 }, { t: 0.54, amp: 0.5 }]), SR, { refractory: 0.03 });
  assert.equal(quick.length, 2, "a shorter refractory time separates them");
});

test("steady noise, hum and silence give no strokes", () => {
  const noisy = new Float32Array(SR * 3);
  const r = rng(3);
  for (let i = 0; i < noisy.length; i++) noisy[i] = 0.02 * r();
  assert.equal(O.detectOnsets(noisy, SR).length, 0, "steady room noise");
  const hum = new Float32Array(SR * 3);
  for (let i = 0; i < hum.length; i++) hum[i] = 0.2 * Math.sin((2 * Math.PI * 60 * i) / SR) + 0.1 * Math.sin((2 * Math.PI * 120 * i) / SR);
  assert.equal(O.detectOnsets(hum, SR).length, 0, "mains hum");
  assert.equal(O.detectOnsets(new Float32Array(SR * 2), SR).length, 0, "silence");
});

test("strokes over steady background noise are still found", () => {
  const strokes = [0.6, 1.1, 1.6, 2.1].map((t) => ({ t, amp: 0.4 }));
  const found = O.detectOnsets(recording(2.6, strokes, { noise: 0.02 }), SR);
  assert.equal(found.length, 4);
  found.forEach((o, i) => assert.ok(Math.abs(o.time - strokes[i].t) < 0.003));
});

test("sensitivity: low ignores quiet strokes that high catches", () => {
  const quiet = [{ t: 0.5, amp: 0.07 }, { t: 1.0, amp: 0.07 }, { t: 1.5, amp: 0.07 }];
  const rec = recording(2, quiet, { noise: 0.0005 });
  assert.equal(O.detectOnsets(rec, SR, { sensitivity: "low" }).length, 0);
  assert.equal(O.detectOnsets(rec, SR, { sensitivity: "high" }).length, 3);
});

test("the opening of the microphone (warm-up) is ignored", () => {
  const found = O.detectOnsets(recording(1.5, [{ t: 0.1, amp: 0.6 }, { t: 0.8, amp: 0.6 }]), SR);
  assert.equal(found.length, 1);
  assert.ok(Math.abs(found[0].time - 0.8) < 0.002);
});

test("works at 44.1 kHz and with the stream counter starting anywhere", () => {
  const sr = 44100;
  const out = new Float32Array(sr * 2);
  const r = rng(11);
  for (const t of [0.7, 1.2]) for (let i = 0; i < 0.03 * sr; i++) out[Math.round(t * sr) + i] += 0.5 * r() * Math.exp(-i / (0.006 * sr));
  const d = new O.OnsetDetector(sr);
  const base = 1_000_000;                       // the audio context has been running a while
  const found = [];
  for (let i = 0; i < out.length; i += 128) found.push(...d.process(out.subarray(i, Math.min(out.length, i + 128)), base + i));
  found.push(...d.flush());
  assert.equal(found.length, 2);
  assert.ok(Math.abs((found[0].frame - base) / sr - 0.7) < 0.002);
  assert.ok(Math.abs((found[1].frame - base) / sr - 1.2) < 0.002);
});

test("the AudioWorklet source embeds the detector and finds a stroke when run like a worklet", () => {
  const src = O.workletSource();
  assert.match(src, /class OnsetDetector/);
  assert.match(src, /registerProcessor\("pocket-onset"/);
  const posted = [];
  const registered = {};
  class Base { constructor() { this.port = { postMessage: (m) => posted.push(m) }; } }
  Object.assign(globalThis, { AudioWorkletProcessor: Base, registerProcessor: (n, c) => { registered[n] = c; }, sampleRate: SR, currentFrame: 0 });
  try {
    new Function(src)();
    const p = new registered["pocket-onset"]({ processorOptions: { sensitivity: "medium" } });
    const rec = recording(1, [{ t: 0.5, amp: 0.5 }]);
    for (let i = 0; i < rec.length; i += 128) {
      globalThis.currentFrame = i;
      assert.equal(p.process([[rec.subarray(i, i + 128)]]), true);
    }
    const onsets = posted.filter((m) => m.type === "onset");
    assert.equal(onsets.length, 1);
    assert.ok(Math.abs(onsets[0].time - 0.5) < 0.002, `time ${onsets[0].time}`);
    assert.ok(posted.some((m) => m.type === "level"));
    p.port.onmessage({ data: { sensitivity: "low" } });
  } finally {
    for (const k of ["AudioWorkletProcessor", "registerProcessor", "sampleRate", "currentFrame"]) delete globalThis[k];
  }
});

test("times() helper is consistent", () => {
  assert.deepEqual(times([{ time: 1 }, { time: 2 }]), [1, 2]);
});
