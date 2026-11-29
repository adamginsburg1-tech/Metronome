"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../src/timing.js");
const F = require("../src/feedback.js");

const plan = (opts = {}) => T.PlaybackPlan.click({
  pattern: T.makePattern({ meter: T.makeMeter(4, 4), subdivision: opts.subdivision || 1, accents: opts.accents }), tempo: T.makeTempo(120, 1 / 4), startTime: 0,
  countInBars: opts.countIn || 0, gaps: opts.gaps,
});
/** Strokes on every grid note of the plan, each `offsetMs` late, with a little jitter pattern. */
const play = (p, t1, offsetMs, jitter = () => 0) => F.gridPoints(p, 0, t1).filter((g) => g.role !== "countIn").map((g, i) => ({ time: g.time + (offsetMs + jitter(i, g)) / 1000, strength: 0.3 }));

test("the grid includes silenced beats and silent bars", () => {
  const p = plan({ accents: [4, 0, 2, 0], gaps: { mode: "cycle", play: 1, mute: 1 } });
  const grid = F.gridPoints(p, 0, 4);
  assert.equal(grid.length, 8, "every beat of two bars, sounded or not");
  assert.deepEqual(grid.slice(0, 4).map((g) => g.sounded), [true, false, true, false]);
  assert.deepEqual(grid.slice(4).map((g) => g.gap), [true, true, true, true]);
  assert.ok(grid[2].pos > 0.49 && grid[2].pos < 0.51, "beat 3 is half way through the bar");
});

test("eventsIn can include muted beats", () => {
  const p = plan({ accents: [4, 0, 2, 0] });
  assert.equal(p.eventsIn(0, 2).length, 2);
  assert.equal(p.eventsIn(0, 2, { includeMuted: true }).length, 4);
});

test("strokes are matched to the nearest grid note with their offset", () => {
  const p = plan();
  const m = F.matchOnsets(play(p, 8, 12), F.gridPoints(p, 0, 8));
  assert.equal(m.hits.length, 16);
  assert.ok(m.hits.every((h) => Math.abs(h.offset - 0.012) < 1e-9));
  assert.equal(m.unmatched.length, 0);
  const early = F.matchOnsets(play(p, 8, -25), F.gridPoints(p, 0, 8));
  assert.ok(early.hits.every((h) => Math.abs(h.offset + 0.025) < 1e-9));
});

test("a stroke between notes, or far from any, does not match", () => {
  const p = plan();
  const grid = F.gridPoints(p, 0, 4);
  const m = F.matchOnsets([{ time: 0.25 }, { time: 1.0 }, { time: 0.74 }], grid); // 0.25 is half-way; 0.74 is 240 ms late
  assert.deepEqual(m.hits.map((h) => h.time), [1.0]);
  assert.equal(m.unmatched.length, 2);
});

test("two strokes for one note: the closer wins, the other is an extra", () => {
  const p = plan();
  const m = F.matchOnsets([{ time: 0.98 }, { time: 1.015 }], F.gridPoints(p, 0, 4));
  assert.equal(m.hits.length, 1);
  assert.ok(Math.abs(m.hits[0].offset - 0.015) < 1e-9);
  assert.equal(m.extras.length, 1);
});

test("strokes in the count-in are skipped", () => {
  const p = plan({ countIn: 1 });
  const m = F.matchOnsets([{ time: 0.5 }, { time: 2.0 }], F.gridPoints(p, 0, 6));
  assert.equal(m.skipped.length, 1);
  assert.equal(m.hits.length, 1);
  assert.equal(m.hits[0].bar, 0);
});

test("subdivisions are part of the grid", () => {
  const p = plan({ subdivision: 2 });
  const m = F.matchOnsets(play(p, 4, 5), F.gridPoints(p, 0, 4));
  assert.equal(m.hits.length, 16);
  assert.ok(m.hits.every((h) => Math.abs(h.offset - 0.005) < 1e-9));
});

test("summary of steady playing: mean, spread, pocket and histogram", () => {
  const p = plan();
  const jitter = (i) => [-6, 4, 0, 8, -3, 5, -7, 2][i % 8];
  const m = F.matchOnsets(play(p, 16, 10, jitter), F.gridPoints(p, 0, 16));
  const s = F.summarize(m.hits);
  assert.equal(s.n, 32);
  assert.ok(Math.abs(s.mean - 10.0) < 0.5, `mean ${s.mean}`);
  assert.ok(s.sd > 3 && s.sd < 7, `sd ${s.sd}`);
  assert.equal(s.inPocket, 1, "all within 20 ms");
  assert.equal(s.hist.counts.reduce((a, b) => a + b, 0), 32);
  assert.equal(s.hist.counts[10] + s.hist.counts[11], 32, "strokes at +4…+18 ms sit in the 0–10 and 10–20 bins");
  assert.ok(Math.abs(s.slope) < 1, "no drift");
  assert.equal(s.byBar.length, 8);
  assert.equal(F.placement(s.mean), "a touch behind the click");
  assert.equal(F.consistency(s.sd), "very tight");
});

test("drift is the slope of the offset over the bars", () => {
  const p = plan();
  // each beat 3 ms later than the last: 12 ms per bar
  const strokes = F.gridPoints(p, 0, 16).map((g, i) => ({ time: g.time + (i * 3) / 1000 }));
  const s = F.summarize(F.matchOnsets(strokes, F.gridPoints(p, 0, 16)).hits);
  assert.ok(Math.abs(s.slope - 12) < 0.2, `slope ${s.slope}`);
  assert.ok(s.mean > 40);
});

test("histogram clamps far strokes into the edge counts", () => {
  const near = Array.from({ length: 8 }, (_, i) => ({ offset: 0, bar: 0, pos: i / 8, gap: false }));
  const s = F.summarize([{ offset: 0.15, bar: 0, pos: 0, gap: false }, { offset: -0.14, bar: 0, pos: 0.25, gap: false }, ...near]);
  assert.equal(s.hist.max, 100, "only 20% are outside, so the usual chart is kept");
  assert.equal(s.hist.over, 1);
  assert.equal(s.hist.under, 1);
  assert.equal(s.hist.counts[10], 8);
});

test("silent bars: how far you drifted while the click was off, and how you came back", () => {
  const p = plan({ gaps: { mode: "cycle", play: 2, mute: 2 } });          // 2 bars click, 2 bars silent
  // on the click bars you sit at +5 ms; through the silent bars you slowly drag: +4 ms per beat
  let silentBeat = 0;
  const strokes = F.gridPoints(p, 0, 16).map((g) => {
    if (!g.gap) { if (g.bar % 4 === 0 && g.grid === 0) silentBeat = 0; return { time: g.time + 0.005 }; }
    silentBeat++;
    return { time: g.time + (5 + 4 * silentBeat) / 1000 };
  });
  const s = F.summarize(F.matchOnsets(strokes, F.gridPoints(p, 0, 16)).hits);
  assert.ok(s.silent.n > 0 && s.click.n > 0);
  assert.ok(s.silent.mean > s.click.mean + 10, `silent ${s.silent.mean} vs click ${s.click.mean}`);
  assert.ok(s.gapBlocks.length >= 1);
  const b = s.gapBlocks[0];
  assert.ok(Math.abs(b.before - 5) < 1, `before ${b.before}`);
  assert.ok(b.delta > 10 && b.delta < 25, `delta ${b.delta}`);
  assert.ok(b.drift > 10 && b.drift < 20, `drift per bar ${b.drift}`);
  assert.ok(b.after !== null && Math.abs(b.after - 5) < 1, "back on the click the offset is back to normal");
  assert.ok(s.gapDelta > 10);
  assert.ok(s.resync !== null && s.resync < 1.5, `back on the click you moved ${s.resync} ms from where you were before`);
});

test("empty and tiny runs do not blow up", () => {
  const s = F.summarize([]);
  assert.equal(s.n, 0);
  assert.equal(s.mean, 0);
  assert.equal(s.gapDelta, null);
  assert.deepEqual(F.matchOnsets([{ time: 1 }], []).unmatched.length, 1);
  assert.equal(F.placement(0), "right on the click");
  assert.equal(F.placement(-40), "clearly ahead of the click");
});

test("the histogram widens when most strokes are far from the click", () => {
  const near = F.summarize([{ offset: 0.02, bar: 0, pos: 0, gap: false }, { offset: 0.03, bar: 0, pos: 0.25, gap: false }]);
  assert.equal(near.hist.max, 100);
  const far = F.summarize([0.12, 0.13, 0.14, 0.11].map((o, i) => ({ offset: o, bar: 0, pos: i / 4, gap: false })));
  assert.equal(far.hist.max, 300, "all four are later than 100 ms");
  assert.equal(far.hist.under + far.hist.over, 0);
  assert.equal(far.hist.counts.reduce((a, b) => a + b, 0), 4);
});
