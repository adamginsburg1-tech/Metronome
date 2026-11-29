/*
 * Timing feedback (D-051): matches detected strokes to the click's grid and describes how you
 * played against it. Pure functions: the page passes in the plan and the strokes found by
 * onset.js, so everything here is testable without a microphone.
 *
 * Offsets are in seconds and positive when you were LATE (after the grid note), negative when
 * EARLY. `summarize` reports milliseconds.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PocketFeedback = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /**
   * Every grid note of `plan` in [t0, t1), including silenced beats and silent (gap) bars:
   * [{ time, bar, grid, pos (bar + fraction), gap, role, sounded }]. `sounded` = a click is heard.
   */
  function gridPoints(plan, t0, t1) {
    return plan.eventsIn(t0, t1, { includeGaps: true, includeMuted: true }).map((e) => {
      const per = plan.segments[e.segment].pattern.eventsPerBar;
      return { time: e.time, bar: e.bar, grid: e.grid, pos: e.bar + e.grid / per, gap: !!e.gap, role: e.role, sounded: !e.gap && e.level > 0 };
    });
  }

  /**
   * Match strokes to the nearest grid note. A stroke only matches when it is within `window` of a
   * grid note (45% of the distance to the neighbouring note, at most `maxWindow` seconds); when two
   * strokes want the same note the closer one wins and the other is an extra (a flam, a double).
   * Strokes during the count-in are skipped.
   * returns { hits: [{ time, offset, bar, pos, grid, gap, strength }], unmatched, extras, skipped }
   */
  function matchOnsets(onsets, grid, { window = 0.45, maxWindow = 0.2 } = {}) {
    const result = { hits: [], unmatched: [], extras: [], skipped: [] };
    if (!grid.length) { result.unmatched = onsets.slice(); return result; }
    const best = new Map();
    for (const o of onsets) {
      let lo = 0, hi = grid.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (grid[mid].time < o.time) lo = mid + 1; else hi = mid; }
      let j = lo;
      if (j > 0 && Math.abs(grid[j - 1].time - o.time) <= Math.abs(grid[j].time - o.time)) j--;
      const g = grid[j];
      const step = Math.min(j > 0 ? g.time - grid[j - 1].time : Infinity, j + 1 < grid.length ? grid[j + 1].time - g.time : Infinity);
      const offset = o.time - g.time;
      if (Math.abs(offset) > Math.min(window * step, maxWindow)) { result.unmatched.push(o); continue; }
      if (g.role === "countIn") { result.skipped.push(o); continue; }
      const hit = { time: o.time, offset, bar: g.bar, pos: g.pos, grid: g.grid, gap: g.gap, strength: o.strength || 0 };
      const prev = best.get(j);
      if (!prev) best.set(j, hit);
      else if (Math.abs(offset) < Math.abs(prev.offset)) { result.extras.push(prev); best.set(j, hit); }
      else result.extras.push(hit);
    }
    result.hits = [...best.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
    return result;
  }

  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const sd = (xs) => { if (xs.length < 2) return 0; const m = mean(xs); return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (xs.length - 1)); };
  const median = (xs) => { if (!xs.length) return 0; const s = xs.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const round1 = (v) => Math.round(v * 10) / 10;

  /** Least-squares slope of y on x (0 when there is nothing to fit). */
  function slope(xs, ys) {
    if (xs.length < 2) return 0;
    const mx = mean(xs), my = mean(ys);
    let num = 0, den = 0;
    for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) * (xs[i] - mx); }
    return den > 1e-12 ? num / den : 0;
  }

  const HIST = Object.freeze({ min: -100, max: 100, bin: 10 });
  /** Used instead when more than 30% of the strokes fall outside the usual chart (a big, uncorrected delay). */
  const HIST_WIDE = Object.freeze({ min: -300, max: 300, bin: 30 });
  const histogram = (ms, range) => {
    const counts = Array((range.max - range.min) / range.bin).fill(0);
    let under = 0, over = 0;
    for (const v of ms) {
      if (v < range.min) under++;
      else if (v >= range.max) over++;
      else counts[Math.floor((v - range.min) / range.bin)]++;
    }
    return { ...range, counts, under, over };
  };

  /**
   * Describe a run: `hits` from matchOnsets in time order. Everything in milliseconds.
   * { n, mean, sd, median, inPocket, within30, early, late, slope (ms per bar), hist, byBar,
   *   click, silent, gapBlocks, gapDelta (ms you slid through silent bars), resync (ms you moved when the click returned) }
   */
  function summarize(hits, { pocket = 20 } = {}) {
    const ms = hits.map((h) => h.offset * 1000);
    let hist = histogram(ms, HIST);
    if (ms.length && (hist.under + hist.over) / ms.length > 0.3) hist = histogram(ms, HIST_WIDE);
    const barsMap = new Map();
    hits.forEach((h, i) => { const b = barsMap.get(h.bar) || { bar: h.bar, vals: [], gap: h.gap }; b.vals.push(ms[i]); barsMap.set(h.bar, b); });
    const byBar = [...barsMap.values()].sort((a, b) => a.bar - b.bar).map((b) => ({ bar: b.bar, n: b.vals.length, mean: round1(mean(b.vals)), gap: b.gap }));
    const clickMs = ms.filter((_, i) => !hits[i].gap), silentMs = ms.filter((_, i) => hits[i].gap);
    const describe = (xs) => ({ n: xs.length, mean: round1(mean(xs)), sd: round1(sd(xs)) });

    // How you did through each silent stretch: before it, during it, and when the click came back.
    const gapBlocks = [];
    for (let i = 0; i < hits.length;) {
      if (!hits[i].gap) { i++; continue; }
      let j = i;
      while (j < hits.length && hits[j].gap) j++;
      const during = ms.slice(i, j);
      const beforeIdx = [], afterIdx = [];
      for (let k = i - 1; k >= 0 && beforeIdx.length < 4 && !hits[k].gap; k--) beforeIdx.push(ms[k]);
      for (let k = j; k < hits.length && afterIdx.length < 4 && !hits[k].gap; k++) afterIdx.push(ms[k]);
      if (during.length >= 3 && beforeIdx.length >= 2) {
        const before = mean(beforeIdx), dur = mean(during);
        gapBlocks.push({
          startBar: hits[i].bar, endBar: hits[j - 1].bar, n: during.length,
          before: round1(before), during: round1(dur), after: afterIdx.length >= 2 ? round1(mean(afterIdx)) : null, delta: round1(dur - before),
          drift: round1(slope(hits.slice(i, j).map((h) => h.pos), during)),
        });
      }
      i = j;
    }
    const afters = gapBlocks.filter((b) => b.after !== null).map((b) => Math.abs(b.after - b.before)); // how far you moved when the click came back
    return {
      n: hits.length,
      mean: round1(mean(ms)), sd: round1(sd(ms)), median: round1(median(ms)),
      inPocket: hits.length ? ms.filter((v) => Math.abs(v) <= pocket).length / hits.length : 0,
      within30: hits.length ? ms.filter((v) => Math.abs(v) <= 30).length / hits.length : 0,
      early: ms.filter((v) => v < -pocket).length, late: ms.filter((v) => v > pocket).length,
      slope: hits.length >= 6 ? round1(slope(hits.map((h) => h.pos), ms)) : 0,
      hist,
      byBar,
      click: describe(clickMs), silent: describe(silentMs),
      gapBlocks,
      gapDelta: gapBlocks.length ? round1(mean(gapBlocks.map((b) => b.delta))) : null,
      resync: afters.length ? round1(mean(afters)) : null,
    };
  }

  /** Plain words for a mean offset in ms: where you sit against the click. */
  function placement(meanMs) {
    const a = Math.abs(meanMs);
    if (a < 6) return "right on the click";
    const how = a < 15 ? "a touch" : a < 30 ? "a little" : "clearly";
    return `${how} ${meanMs > 0 ? "behind" : "ahead of"} the click`;
  }
  /** Plain words for the spread (standard deviation, ms): how steady your hits are. */
  function consistency(sdMs) {
    if (sdMs < 8) return "very tight";
    if (sdMs < 15) return "tight";
    if (sdMs < 25) return "fairly even";
    if (sdMs < 40) return "loose";
    return "all over the place";
  }

  return { gridPoints, matchOnsets, summarize, placement, consistency, slope, HIST, HIST_WIDE };
});
