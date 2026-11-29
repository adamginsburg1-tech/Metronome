// Run with: node --test 'web/test/*.test.js'
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../src/timing.js");

const quarterPlan = (bpm, { pattern = {}, ...rest } = {}) =>
  T.PlaybackPlan.click({ pattern: T.makePattern({ meter: T.makeMeter(4, 4), ...pattern }), tempo: T.makeTempo(bpm), ...rest });

test("quarter notes at 60/120/300 BPM land on exact times", () => {
  for (const [bpm, interval] of [[60, 1], [120, 0.5], [300, 0.2]]) {
    const ev = quarterPlan(bpm).eventsIn(0, interval * 16 - 1e-9);
    assert.equal(ev.length, 16);
    ev.forEach((e, k) => {
      assert.ok(Math.abs(e.time - k * interval) < 1e-12, `${bpm} BPM event ${k}`);
      assert.equal(e.bar, Math.floor(k / 4));
      assert.equal(e.level, k % 4 === 0 ? T.LEVEL.downbeat : T.LEVEL.normal);
    });
  }
});

test("meter defaults match the Swift core", () => {
  assert.deepEqual(T.makeMeter(7, 8).grouping, [2, 2, 3]);
  assert.deepEqual(T.makeMeter(6, 8).grouping, [3, 3]);
  assert.deepEqual(T.makeMeter(5, 8).grouping, [2, 3]);
  assert.deepEqual(T.makeMeter(4, 4).grouping, [1, 1, 1, 1]);
  assert.equal(T.makeMeter(6, 8).defaultBeatUnit, 3 / 8);
  assert.deepEqual(T.defaultAccents(T.makeMeter(4, 4)), [4, 2, 2, 2]);
  assert.deepEqual(T.defaultAccents(T.makeMeter(7, 8)), [4, 2, 3, 2, 3, 2, 2]);
  assert.throws(() => T.makeMeter(7, 8, [3, 3]));
  assert.throws(() => T.makeTempo(19.99));
  assert.throws(() => T.makeTempo(300.01));
  assert.throws(() => T.makePattern({ meter: T.makeMeter(4, 4), subdivision: 9 }));
});

test("6/8 at dotted quarter = 60 has a two-second bar", () => {
  const meter = T.makeMeter(6, 8);
  const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter }), tempo: T.makeTempo(60, meter.defaultBeatUnit) });
  assert.ok(Math.abs(plan.startTimeOfBar(1) - 2) < 1e-12);
  assert.deepEqual(plan.eventsIn(0, 2 - 1e-9).map((e) => e.level), [4, 2, 2, 3, 2, 2]);
});

test("no drift: septuplets at 113.37 BPM stay within 1 µs over an hour", () => {
  const plan = quarterPlan(113.37, { pattern: { subdivision: 7 } });
  const ev = plan.eventsIn(0, 3600);
  const step = 60 / 113.37 / 7;
  let worst = 0;
  ev.forEach((e, k) => { worst = Math.max(worst, Math.abs(e.time - k * step)); });
  assert.ok(worst < 1e-6, `worst ${worst}`);
  assert.equal(ev.length, Math.ceil(3600 / step));
});

test("adjacent random windows return each event exactly once", () => {
  const meter = T.makeMeter(7, 8);
  const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter, subdivision: 5 }), tempo: T.makeTempo(241.3, 1 / 8), countInBars: 2, startTime: 0.1 });
  const total = 120;
  const reference = plan.eventsIn(0, total);
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const got = [];
  for (let t = 0; t < total;) {
    const end = Math.min(total, t + 0.0001 + rand() * 0.2);
    got.push(...plan.eventsIn(t, end));
    t = end;
  }
  assert.deepEqual(got, reference);
});

test("count-in precedes bar 0, units only", () => {
  const plan = quarterPlan(120, { pattern: { subdivision: 2 }, countInBars: 1 });
  const ev = plan.eventsIn(0, 3 - 1e-9);
  assert.deepEqual(ev.filter((e) => e.role === "countIn").map((e) => e.time), [0, 0.5, 1, 1.5]);
  const music = ev.filter((e) => e.role === "music");
  assert.equal(music[0].time, 2);
  assert.equal(music[0].bar, 0);
  assert.equal(music.length, 4);
});

test("muted units keep the grid", () => {
  const meter = T.makeMeter(4, 4);
  const pattern = T.makePattern({ meter, accents: [4, 0, 2, 0], subLevel: 0 });
  const plan = T.PlaybackPlan.click({ pattern, tempo: T.makeTempo(120) });
  assert.deepEqual(plan.eventsIn(0, 2 - 1e-9).map((e) => e.time), [0, 1]);
});

test("tempo change at next bar keeps earlier events identical", () => {
  const original = quarterPlan(112.3, { pattern: { subdivision: 2 }, countInBars: 1, startTime: 5.25 });
  const now = 12.34;
  const bar = original.firstBarAtOrAfter(now);
  const boundary = original.startTimeOfBar(bar);
  assert.ok(boundary >= now && original.startTimeOfBar(bar - 1) < now);
  const changed = original.changingTempo(T.makeTempo(117.3), bar);
  assert.deepEqual(changed.eventsIn(0, boundary), original.eventsIn(0, boundary));
  const after = changed.eventsIn(boundary, boundary + 10);
  assert.equal(after[0].time, boundary);
  assert.equal(after[0].level, T.LEVEL.downbeat);
  after.forEach((e, k) => assert.ok(Math.abs(e.time - (boundary + k * 60 / 117.3 / 2)) < 1e-9));
});

test("pattern change at next bar switches meter cleanly", () => {
  const plan = quarterPlan(120);
  const changed = plan.changingPattern(T.makePattern({ meter: T.makeMeter(7, 8) }), 2);
  assert.equal(changed.startTimeOfBar(2), 4);
  // 7/8 at quarter = 120 → 3.5 quarters = 1.75 s per bar.
  const ev = changed.eventsIn(4, 4 + 1.75 - 1e-9);
  assert.equal(ev.length, 7);
  assert.deepEqual(ev.map((e) => e.level), [4, 2, 3, 2, 3, 2, 2]);
});

test("firstBarAtOrAfter", () => {
  const plan = quarterPlan(120, { countInBars: 1 });
  assert.equal(plan.firstBarAtOrAfter(0), -1);
  assert.equal(plan.firstBarAtOrAfter(0.01), 0);
  assert.equal(plan.firstBarAtOrAfter(2), 0);
  assert.equal(plan.firstBarAtOrAfter(2.01), 1);
  assert.equal(plan.firstBarAtOrAfter(202), 100);
});

test("invalid plans are rejected", () => {
  const pattern = T.makePattern({ meter: T.makeMeter(4, 4) });
  const tempo = T.makeTempo(120);
  assert.throws(() => new T.PlaybackPlan([]));
  assert.throws(() => new T.PlaybackPlan([T.makeSegment({ pattern, tempo }), T.makeSegment({ pattern, tempo, bars: 1 })]));
  assert.throws(() => new T.PlaybackPlan([T.makeSegment({ pattern, tempo, bars: 0 })]));
});

test("beat grids follow the tempo's beat unit", () => {
  const four = T.makePattern({ meter: T.makeMeter(4, 4), subdivision: 2 });
  assert.deepEqual(T.beatGrids(four, 1 / 4), [0, 2, 4, 6]);
  const six = T.makePattern({ meter: T.makeMeter(6, 8) });
  assert.deepEqual(T.beatGrids(six, 3 / 8), [0, 3]);
  const seven = T.makePattern({ meter: T.makeMeter(7, 8) });
  assert.deepEqual(T.beatGrids(seven, 1 / 8), [0, 1, 2, 3, 4, 5, 6]);
});

test("tempo change on the next beat lands mid-bar and keeps the bar counting", () => {
  const plan = quarterPlan(120, { pattern: { subdivision: 2 } });
  // At t = 0.3 s the next beat is beat 2 of bar 0 (t = 0.5, grid 2).
  const pos = plan.firstBoundaryAtOrAfter(0.3, "beat");
  assert.deepEqual(pos, { bar: 0, grid: 2 });
  const changed = plan.changingTempoAt(T.makeTempo(60), pos);
  assert.deepEqual(changed.eventsIn(0, 0.5), plan.eventsIn(0, 0.5));
  const after = changed.eventsIn(0.5, 9);
  // From beat 2: eighths at 60 BPM = 0.5 s apart.
  after.forEach((e, k) => assert.ok(Math.abs(e.time - (0.5 + k * 0.5)) < 1e-9));
  assert.deepEqual(after.slice(0, 5).map((e) => [e.bar, e.unit, e.sub]), [[0, 1, 0], [0, 1, 1], [0, 2, 0], [0, 2, 1], [0, 3, 0]]);
  assert.equal(after[6].bar, 1);
  assert.equal(after[6].level, T.LEVEL.downbeat);
  assert.equal(changed.startTimeOfBar(1), 3.5);
});

test("next beat in 6/8 is the next dotted quarter", () => {
  const meter = T.makeMeter(6, 8);
  const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter }), tempo: T.makeTempo(60, meter.defaultBeatUnit) });
  assert.deepEqual(plan.firstBoundaryAtOrAfter(0.1, "beat"), { bar: 0, grid: 3 });
  assert.deepEqual(plan.firstBoundaryAtOrAfter(1.1, "beat"), { bar: 1, grid: 0 });
});

test("pattern change after a mid-bar tempo change still lands on the bar line", () => {
  const plan = quarterPlan(120).changingTempoAt(T.makeTempo(100), { bar: 0, grid: 1 });
  const changed = plan.changingPattern(T.makePattern({ meter: T.makeMeter(3, 4) }), 1);
  const bar1 = changed.startTimeOfBar(1);
  assert.ok(Math.abs(bar1 - (0.5 + 3 * 0.6)) < 1e-9);
  assert.deepEqual(changed.eventsIn(bar1, bar1 + 1.8 - 1e-9).map((e) => e.level), [4, 2, 2]);
  assert.throws(() => plan.changingAt({ bar: 0, grid: 2 }, (s) => ({ ...s, pattern: T.makePattern({ meter: T.makeMeter(3, 4) }) })));
});

test("segment spans tile the timeline for a practice ladder", () => {
  const meter = T.makeMeter(4, 4);
  const play = T.makePattern({ meter, subdivision: 2 });
  const silent = T.makePattern({ meter, accents: [0, 0, 0, 0], subLevel: 0 });
  const countIn = T.makePattern({ meter });
  const t1 = T.makeTempo(120), t2 = T.makeTempo(150);
  const plan = new T.PlaybackPlan([
    T.makeSegment({ pattern: countIn, tempo: t1, bars: 1, role: "countIn" }),
    T.makeSegment({ pattern: play, tempo: t1, bars: 2 }),
    T.makeSegment({ pattern: silent, tempo: t2, bars: 3 }),
    T.makeSegment({ pattern: countIn, tempo: t2, bars: 1, role: "countIn" }),
    T.makeSegment({ pattern: play, tempo: t2, bars: 2 }),
  ], 1);
  assert.equal(plan.segmentCount, 5);
  const spans = [0, 1, 2, 3, 4].map((i) => plan.segmentSpan(i));
  assert.deepEqual(spans.map((s) => +s.start.toFixed(9)), [1, 3, 7, 11.8, 13.4]);
  for (let i = 1; i < 5; i++) assert.equal(spans[i].start, spans[i - 1].end);
  assert.ok(Math.abs(plan.endTime - 16.6) < 1e-9);
  // The rest is silent: no events between the end of stage 1 and the count-in.
  assert.equal(plan.eventsIn(spans[2].start, spans[2].end).length, 0);
  assert.equal(plan.eventsIn(spans[3].start, spans[3].end).every((e) => e.role === "countIn"), true);
  assert.equal(plan.segmentSpan(9), null);
});

test("'step' boundary is the very next grid point", () => {
  const plan = quarterPlan(120, { pattern: { subdivision: 2 } });
  assert.deepEqual(plan.firstBoundaryAtOrAfter(0.3, "step"), { bar: 0, grid: 2 });
  assert.deepEqual(plan.firstBoundaryAtOrAfter(0.26, "step"), { bar: 0, grid: 2 });
  assert.deepEqual(plan.firstBoundaryAtOrAfter(0.2, "step"), { bar: 0, grid: 1 });
  const changed = plan.changingTempoAt(T.makeTempo(60), plan.firstBoundaryAtOrAfter(0.2, "step"));
  assert.deepEqual(changed.eventsIn(0, 0.25), plan.eventsIn(0, 0.25));
  assert.ok(Math.abs(changed.eventsIn(0.25, 2)[1].time - 0.75) < 1e-9); // from 0.25 s, eighths 0.5 s apart
});

test("accents can change mid-bar; meter or subdivision cannot", () => {
  const meter = T.makeMeter(4, 4);
  const plan = quarterPlan(120);
  const accented = T.makePattern({ meter, accents: [4, 0, 3, 2] });
  const changed = plan.changingAt({ bar: 0, grid: 1 }, (s) => ({ ...s, pattern: accented }));
  assert.deepEqual(changed.eventsIn(0, 2 - 1e-9).map((e) => [e.unit, e.level]), [[0, 4], [2, 3], [3, 2]]);
  assert.deepEqual(changed.eventsIn(2, 4 - 1e-9).map((e) => e.level), [4, 3, 2]);
  assert.throws(() => plan.changingAt({ bar: 0, grid: 1 }, (s) => ({ ...s, pattern: T.makePattern({ meter, subdivision: 2 }) })));
  assert.throws(() => plan.changingAt({ bar: 0, grid: 1 }, (s) => ({ ...s, pattern: T.makePattern({ meter: T.makeMeter(3, 4) }) })));
});

// ---------- gap click ----------
const GAP_SEQUENCE_12345_30 = "0000001000000001000000000101011000011001000100000110001000110000"; // must match the Swift core (GapTests)

test("cycle gaps: play 2 bars, 2 silent, repeating; count-in never silent", () => {
  const plan = quarterPlan(120, { countInBars: 1, gaps: { mode: "cycle", play: 2, mute: 2 } });
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((b) => plan.isGapBar(b)), [false, false, true, true, false, false, true, true]);
  assert.equal(plan.isGapBar(-1), false);
  const audible = plan.eventsIn(0, 2 + 8 * 2 - 1e-9);
  assert.equal(audible.filter((e) => e.role === "countIn").length, 4);
  assert.deepEqual([...new Set(audible.filter((e) => e.role === "music").map((e) => e.bar))], [0, 1, 4, 5]);
  const all = plan.eventsIn(0, 18 - 1e-9, { includeGaps: true });
  assert.equal(all.filter((e) => e.gap).length, 16);
  assert.ok(all.filter((e) => e.gap).every((e) => [2, 3, 6, 7].includes(e.bar)));
});

test("random gaps are reproducible from the seed and follow the rules", () => {
  const make = (seed) => quarterPlan(120, { gaps: { mode: "random", percent: 30, seed } });
  const seq = (p) => Array.from({ length: 64 }, (_, b) => (p.isGapBar(b) ? 1 : 0)).join("");
  assert.equal(seq(make(12345)), GAP_SEQUENCE_12345_30);
  assert.equal(seq(make(12345)), seq(make(12345)));
  assert.notEqual(seq(make(12345)), seq(make(777)));
  const long = make(42);
  const bars = Array.from({ length: 5000 }, (_, b) => long.isGapBar(b));
  assert.equal(bars[0] || bars[1], false, "warm-up bars are never silent");
  for (let b = 2; b < bars.length; b++) assert.ok(!(bars[b] && bars[b - 1] && bars[b - 2]), `3 silent bars in a row at ${b}`);
  const share = bars.filter(Boolean).length / bars.length;
  assert.ok(share > 0.2 && share < 0.32, `share ${share}`);
});

test("gaps never move clicks and survive tempo changes", () => {
  const plain = quarterPlan(120, { pattern: { subdivision: 2 } });
  const gapped = plain.withGaps({ mode: "cycle", play: 1, mute: 1 });
  const all = gapped.eventsIn(0, 8, { includeGaps: true });
  assert.deepEqual(all.map((e) => e.time), plain.eventsIn(0, 8).map((e) => e.time));
  const changed = gapped.changingTempoAt(T.makeTempo(90), { bar: 1, grid: 0 });
  assert.equal(changed.isGapBar(1), true);
  assert.deepEqual(changed.gaps, gapped.gaps);
  // adjacent windows still never repeat or skip
  let got = [];
  for (let t = 0; t < 20; t += 0.137) got = got.concat(changed.eventsIn(t, Math.min(20, t + 0.137)));
  assert.deepEqual(got, changed.eventsIn(0, 20));
});

// ---------- swing ----------
test("swing delays only the second note of each pair; beats stay exact", () => {
  const meter = T.makeMeter(4, 4);
  const eighths = T.PlaybackPlan.click({ pattern: T.makePattern({ meter, subdivision: 2, swing: 60 }), tempo: T.makeTempo(120) });
  // Beat = 0.5 s; the off-eighth lands at 60% of the beat (0.3 s) instead of 0.25 s.
  const ev = eighths.eventsIn(0, 2 - 1e-9);
  assert.deepEqual(ev.map((e) => +e.time.toFixed(9)), [0, 0.3, 0.5, 0.8, 1, 1.3, 1.5, 1.8]);
  const sixteenths = T.PlaybackPlan.click({ pattern: T.makePattern({ meter, subdivision: 4, swing: 60 }), tempo: T.makeTempo(120) });
  // Sixteenths pair within each eighth: 0, 0.15, 0.25, 0.4, 0.5 …
  assert.deepEqual(sixteenths.eventsIn(0, 0.5 + 1e-9).map((e) => +e.time.toFixed(9)), [0, 0.15, 0.25, 0.4, 0.5]);
  // Triplet swing ≈ 67%
  const triplet = T.PlaybackPlan.click({ pattern: T.makePattern({ meter, subdivision: 2, swing: 67 }), tempo: T.makeTempo(120) });
  assert.ok(Math.abs(triplet.eventsIn(0, 0.5)[1].time - 0.335) < 1e-9);
});

test("swing ignores subdivisions that don't pair, and is bounded", () => {
  const meter = T.makeMeter(4, 4);
  const triplets = T.PlaybackPlan.click({ pattern: T.makePattern({ meter, subdivision: 3, swing: 70 }), tempo: T.makeTempo(120) });
  assert.deepEqual(triplets.eventsIn(0, 0.5 - 1e-9).map((e) => +e.time.toFixed(9)), [0, +(0.5 / 3).toFixed(9), +(1 / 3).toFixed(9)]);
  assert.throws(() => T.makePattern({ meter, subdivision: 2, swing: 80 }));
  assert.throws(() => T.makePattern({ meter, subdivision: 2, swing: 40 }));
  // Heaviest swing still keeps every note in order.
  const heavy = T.PlaybackPlan.click({ pattern: T.makePattern({ meter, subdivision: 8, swing: 75 }), tempo: T.makeTempo(300) });
  const times = heavy.eventsIn(0, 10).map((e) => e.time);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] > times[i - 1]);
});

test("swing: windows stay exact and swing can change mid-bar", () => {
  const meter = T.makeMeter(4, 4);
  const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter, subdivision: 2, swing: 64 }), tempo: T.makeTempo(97) });
  let got = [];
  for (let t = 0; t < 30; t += 0.0737) got = got.concat(plan.eventsIn(t, Math.min(30, t + 0.0737)));
  assert.deepEqual(got, plan.eventsIn(0, 30));
  const straight = T.makePattern({ meter, subdivision: 2 });
  const changed = plan.changingAt({ bar: 0, grid: 2 }, (s) => ({ ...s, pattern: straight }));
  const ev = changed.eventsIn(0, 60 / 97 * 4 - 1e-9).map((e) => e.time / (60 / 97));
  assert.ok(Math.abs(ev[1] - 0.64) < 1e-9, "first pair still swung");
  assert.ok(Math.abs(ev[3] - 1.5) < 1e-9, "straight from beat 2");
});

// ---------- grooves ----------
{
  const T = require("../src/timing.js");
  const test = require("node:test");
  const assert = require("node:assert");
  const meter = T.makeMeter(4, 4);
  const rock = { stepsPerUnit: 4, lanes: { kick: [3, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0], hat: [2, 0, 1, 0, 2, 0, 1, 0, 2, 0, 1, 0, 2, 0, 1, 0] } };
  test("groove hits fall on the 16th grid at tempo", () => {
    const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter }), tempo: T.makeTempo(120) });
    const ev = plan.grooveEventsIn(0, 2, rock);
    const hats = ev.filter((e) => e.lane === "hat").map((e) => +e.time.toFixed(6));
    assert.deepStrictEqual(hats, [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75]);
    assert.deepStrictEqual(ev.filter((e) => e.lane === "kick").map((e) => e.time), [0, 1]);
  });
  test("groove windows never repeat or skip", () => {
    const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter, subdivision: 2, swing: 62 }), tempo: T.makeTempo(137), countInBars: 1, startTime: 0.3 });
    const all = plan.grooveEventsIn(0, 20, rock);
    let got = [];
    for (let t = 0; t < 20; t += 0.0371) got = got.concat(plan.grooveEventsIn(t, Math.min(20, t + 0.0371), rock));
    assert.deepStrictEqual(got.map((e) => e.time + e.lane), all.map((e) => e.time + e.lane));
  });
  test("count-in is silent and groove offbeats land on swung clicks", () => {
    const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter, subdivision: 2, swing: 66 }), tempo: T.makeTempo(100), countInBars: 1 });
    const ev = plan.grooveEventsIn(0, 30, rock);
    assert.ok(ev[0].time >= plan.startTimeOfBar(0) - 1e-9);
    const offClicks = plan.eventsIn(0, 30).filter((e) => e.role === "music" && e.sub === 1).map((e) => e.time);
    const offHats = ev.filter((e) => e.lane === "hat" && e.step % 4 === 2).map((e) => e.time);
    offHats.forEach((t, i) => assert.ok(Math.abs(t - offClicks[i]) < 1e-9));
  });
  test("tempo change mid-bar keeps grooves continuous and gap bars are silent", () => {
    const pattern = T.makePattern({ meter });
    let plan = T.PlaybackPlan.click({ pattern, tempo: T.makeTempo(120), gaps: { mode: "cycle", play: 1, mute: 1 } });
    plan = plan.changingTempoAt(T.makeTempo(60), { bar: 0, grid: 2 });
    const hats = plan.grooveEventsIn(0, 6, rock).filter((e) => e.lane === "hat");
    // bar 0: 8 hats over 0.5 s at 120, then beats 3–4 at 60 (1 s each)
    assert.deepStrictEqual(hats.filter((e) => e.bar === 0).map((e) => +e.time.toFixed(6)), [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5]);
    assert.strictEqual(hats.filter((e) => e.bar === 1).length, 0);
  });
}
{
  const T = require("../src/timing.js");
  const test = require("node:test");
  const assert = require("node:assert");
  test("groove swings eighths over a quarter-note click", () => {
    const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter: T.makeMeter(4, 4), subdivision: 1, swing: 66 }), tempo: T.makeTempo(60) });
    const g = { stepsPerUnit: 4, lanes: { hat: [2, 0, 2, 0] } };
    assert.deepStrictEqual(plan.grooveEventsIn(0, 2, g).map((e) => +e.time.toFixed(4)), [0, 0.66, 1, 1.66]);
    assert.deepStrictEqual(plan.eventsIn(0, 2).map((e) => e.time), [0, 1]);
  });
}
{
  const T = require("../src/timing.js");
  const test = require("node:test");
  const assert = require("node:assert");
  const m44 = T.makeMeter(4, 4);
  test("a sixteenth groove swings its sixteenths under a quarter-note click", () => {
    const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter: m44, swing: 66 }), tempo: T.makeTempo(120) });
    const hats = plan.grooveEventsIn(0, 0.499, { stepsPerUnit: 4, lanes: { hat: Array(16).fill(2) } }).map((e) => +e.time.toFixed(4));
    // eighth = 0.25 s; off-sixteenth at 1.32 × 0.125 s
    assert.deepStrictEqual(hats.slice(0, 4), [0, 0.165, 0.25, 0.415]);
  });
  test("an eighth groove swings its eighths under a sixteenth-note click", () => {
    const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter: m44, subdivision: 4, swing: 66 }), tempo: T.makeTempo(120) });
    const hats = plan.grooveEventsIn(0, 0.499, { stepsPerUnit: 4, lanes: { hat: [2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0] } }).map((e) => +e.time.toFixed(4));
    assert.deepStrictEqual(hats, [0, 0.33]);
  });
}
{
  const T = require("../src/timing.js");
  const test = require("node:test");
  const assert = require("node:assert");
  test("playhead lane does not change how an eighth groove pairs", () => {
    const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter: T.makeMeter(4, 4), swing: 67 }), tempo: T.makeTempo(120) });
    const eighths = [2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0];
    const withStep = plan.grooveEventsIn(0, 0.999, { stepsPerUnit: 4, lanes: { hat: eighths, _step: Array(16).fill(1) } }).filter((e) => e.lane === "hat").map((e) => +e.time.toFixed(4));
    assert.deepStrictEqual(withStep, [0, 0.335, 0.5, 0.835]);
  });
}
{
  const T = require("../src/timing.js");
  const test = require("node:test");
  const assert = require("node:assert");
  test("groove swing pairs restart each bar in 7/8 (same frames as the Swift core)", () => {
    const plan = T.PlaybackPlan.click({ pattern: T.makePattern({ meter: T.makeMeter(7, 8), swing: 75 }), tempo: T.makeTempo(120, 1 / 8) });
    const g = { stepsPerUnit: 2, lanes: { hat: [2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0] } };
    const frames = plan.grooveEventsIn(0, 3.5 + 1e-6, g).map((e) => Math.round(e.time * 48000));
    assert.deepStrictEqual(frames, [0, 36000, 48000, 84000, 96000, 132000, 144000, 168000]);
  });
}

test("custom meter ids round-trip and reject nonsense", () => {
  assert.equal(T.customMeterId(7, 16, [3, 2, 2]), "c:7/16:3+2+2");
  assert.equal(T.customMeterId(5, 8), "c:5/8:2+3", "no grouping gives the usual one");
  assert.deepEqual(T.parseCustomMeterId("c:7/16:3+2+2"), { num: 7, den: 16, grouping: [3, 2, 2] });
  assert.deepEqual(T.parseCustomMeterId("c:32/32:" + Array(32).fill(1).join("+")), { num: 32, den: 32, grouping: Array(32).fill(1) });
  for (const bad of ["7/8", "c:7/8", "c:7/8:2+2", "c:7/8:2+2+4", "c:7/5:2+2+3", "c:0/4:", "c:33/4:33", "c:7/8:2++5", "c:7/8:0+7", "x:7/8:2+2+3", "", null, undefined]) {
    assert.equal(T.parseCustomMeterId(bad), null, String(bad));
  }
  assert.throws(() => T.customMeterId(7, 8, [2, 2]), T.TimingError);
  assert.throws(() => T.customMeterId(7, 3), T.TimingError);
});

test("a custom meter plays with its own grouping and beat unit", () => {
  const m = T.makeMeter(11, 16, [3, 3, 3, 2]);
  assert.equal(m.label, "11/16 (3+3+3+2)");
  assert.deepEqual([...m.groupStarts], [0, 3, 6, 9]);
  const pattern = T.makePattern({ meter: m, subdivision: 2 });
  assert.equal(pattern.eventsPerBar, 22);
  const levels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => T.levelAt(pattern, i * 2));
  assert.deepEqual(levels, [4, 2, 2, 3, 2, 2, 3, 2, 2, 3, 2]);
  const plan = T.PlaybackPlan.click({ pattern, tempo: T.makeTempo(200, m.defaultBeatUnit), startTime: 0 });
  // 200 sixteenth-note beats a minute = 0.3 s per beat, a click on each half beat.
  const events = plan.eventsIn(0, 1.2);
  assert.equal(events.filter((e) => e.sub === 0).length, 4);
  assert.equal(events.length, 8);
  assert.ok(Math.abs(events[1].time - 0.15) < 1e-9);
});

test("grouping suggestions cover the usual choices", () => {
  const sums = (n) => T.groupingSuggestions(n, 8).every((g) => g.reduce((a, b) => a + b, 0) === n);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 16, 17, 25, 32]) assert.ok(sums(n), `sums for ${n}`);
  const names = (n, d = 8) => T.groupingSuggestions(n, d).map((g) => g.join("+"));
  assert.deepEqual(names(7).slice(0, 2), ["1+1+1+1+1+1+1", "2+2+3"]);
  assert.deepEqual([...names(7)].sort(), ["1+1+1+1+1+1+1", "2+2+3", "2+3+2", "3+2+2"].sort());
  assert.deepEqual(names(4, 4), ["1+1+1+1", "2+2"]);
  assert.ok(names(5).includes("3+2") && names(5).includes("2+3"));
  assert.ok(names(8).includes("3+3+2") && names(8).includes("2+3+3") && names(8).includes("4+4"));
  assert.ok(names(32).length <= 10 && new Set(names(32)).size === names(32).length);
});

// ---- cross rhythms (polyEventsIn) ----
const polyTimes = (plan, poly, t0, t1) => plan.polyEventsIn(t0, t1, poly).map((e) => Math.round(e.time * 1e6) / 1e6);
const clickPlan = (meter, bpm, opts = {}) => T.PlaybackPlan.click({
  pattern: T.makePattern({ meter, subdivision: opts.subdivision || 1 }), tempo: T.makeTempo(bpm, meter.defaultBeatUnit), startTime: 0, ...opts.plan,
});

test("3 over 4 in 4/4 spreads three notes across each bar", () => {
  const plan = clickPlan(T.makeMeter(4, 4), 120); // a bar is 2 s
  const events = plan.polyEventsIn(0, 4, { notes: 3, beats: 4 });
  assert.deepEqual(events.map((e) => Math.round(e.time * 1e6) / 1e6), [0, 0.666667, 1.333333, 2, 2.666667, 3.333333]);
  assert.deepEqual(events.map((e) => e.bar), [0, 0, 0, 1, 1, 1]);
  assert.deepEqual(events.map((e) => e.level), [2, 1, 1, 2, 1, 1]);
});

test("3 over 2 is a hemiola: six notes a bar, an accent on every third", () => {
  const plan = clickPlan(T.makeMeter(4, 4), 120);
  const events = plan.polyEventsIn(0, 2, { notes: 3, beats: 2 });
  assert.deepEqual(events.map((e) => Math.round(e.time * 1e6) / 1e6), [0, 0.333333, 0.666667, 1, 1.333333, 1.666667]);
  assert.deepEqual(events.map((e) => e.level), [2, 1, 1, 2, 1, 1]);
  assert.deepEqual(events.map((e) => e.index), [0, 1, 2, 3, 4, 5]);
});

test("cross-rhythm windows never repeat or skip a note", () => {
  const plan = clickPlan(T.makeMeter(7, 8, [2, 2, 3]), 180, { plan: { countInBars: 1 } });
  const poly = { notes: 5, beats: 3 };
  const whole = plan.polyEventsIn(0, 30, poly);
  const chunked = [];
  for (let t = 0; t < 30; t += 0.137) chunked.push(...plan.polyEventsIn(t, Math.min(30, t + 0.137), poly));
  assert.equal(chunked.length, whole.length);
  assert.deepEqual(chunked.map((e) => e.time), whole.map((e) => e.time));
  assert.ok(whole.length > 20);
});

test("cross-rhythm notes are silent in the count-in and in gap bars", () => {
  const plan = clickPlan(T.makeMeter(4, 4), 120, { plan: { countInBars: 1, gaps: { mode: "cycle", play: 1, mute: 1 } } });
  const events = plan.polyEventsIn(0, 10, { notes: 3, beats: 4 });
  // 1 count-in bar (0–2 s), then music bars: bar 0 plays (2–4 s), bar 1 is a gap (4–6 s),
  // bar 2 plays (6–8 s), bar 3 is a gap (8–10 s)
  assert.deepEqual([...new Set(events.map((e) => e.bar))], [0, 2]);
  assert.ok(events.every((e) => e.time >= 2));
});

test("cross-rhythm notes follow a tempo change", () => {
  const meter = T.makeMeter(4, 4);
  let plan = clickPlan(meter, 120);
  plan = plan.changingTempoAt(T.makeTempo(60), { bar: 1, grid: 0 });
  const times = polyTimes(plan, { notes: 4, beats: 4 }, 0, 6);
  // bar 0 at 120 BPM: a note every 0.5 s; bar 1 starts at 2 s at 60 BPM: a note every second
  assert.deepEqual(times, [0, 0.5, 1, 1.5, 2, 3, 4, 5]);
});

test("compound meters count the dotted beat", () => {
  const meter = T.makeMeter(6, 8);
  const plan = clickPlan(meter, 60); // dotted-quarter beat = 1 s; a bar is 2 s
  assert.deepEqual(polyTimes(plan, { notes: 3, beats: 2 }, 0, 4), [0, 0.666667, 1.333333, 2, 2.666667, 3.333333]);
});

test("a bar that is not a whole number of cycles ends on a cut-off cycle", () => {
  const plan = clickPlan(T.makeMeter(7, 8, [2, 2, 3]), 120); // beat = an eighth at 120 per minute: 0.5 s, a bar is 3.5 s
  const events = plan.polyEventsIn(0, 3.5, { notes: 3, beats: 2 }); // 3 notes in 2 eighths: a note every 1/3 s
  assert.equal(events.length, 11, "3.5 s / (1/3 s) = 10.5, so the 11th note starts and the cycle is cut off");
  assert.deepEqual(events.slice(0, 4).map((e) => e.level), [2, 1, 1, 2]);
  assert.ok(events.every((e) => e.time < 3.5));
  assert.equal(plan.polyEventsIn(3.5, 7, { notes: 3, beats: 2 })[0].index, 0, "the next bar starts a fresh cycle");
});

// ---- tempo trainer (trainerNext) ----
const trainerRun = (cfg, start, steps) => {
  const out = [];
  let state = { bpm: start, dir: 1 };
  for (let i = 0; i < steps; i++) { state = T.trainerNext(state, { base: start, ...cfg }); out.push(state.stop ? "stop" : state.bpm); }
  return out;
};

test("trainer steps up to the target and holds", () => {
  assert.deepEqual(trainerRun({ step: 5, target: 120, end: "hold" }, 100, 7), [105, 110, 115, 120, 120, 120, 120]);
  assert.equal(T.trainerNext({ bpm: 120, dir: 1 }, { step: 5, target: 120, base: 100, end: "hold" }).held, true);
});

test("trainer never overshoots the target", () => {
  assert.deepEqual(trainerRun({ step: 15, target: 120, end: "hold" }, 100, 4), [115, 120, 120, 120]);
  assert.deepEqual(trainerRun({ step: -15, target: 80, end: "hold" }, 100, 4), [85, 80, 80, 80]);
});

test("trainer slows down toward a lower target", () => {
  assert.deepEqual(trainerRun({ step: -10, target: 90, end: "hold" }, 120, 5), [110, 100, 90, 90, 90]);
});

test("trainer stops after a bar block at the target", () => {
  assert.deepEqual(trainerRun({ step: 10, target: 120, end: "stop" }, 100, 5), [110, 120, "stop", "stop", "stop"]);
});

test("trainer bounces between the start and the target", () => {
  assert.deepEqual(trainerRun({ step: 10, target: 120, end: "bounce" }, 100, 9), [110, 120, 110, 100, 110, 120, 110, 100, 110]);
  assert.deepEqual(trainerRun({ step: -10, target: 80, end: "bounce" }, 100, 6), [90, 80, 90, 100, 90, 80]);
  assert.deepEqual(trainerRun({ step: 15, target: 120, end: "bounce" }, 100, 6), [115, 120, 105, 100, 115, 120], "the way back never goes past the start");
});

test("trainer carries on from a tempo the player changed by hand", () => {
  const cfg = { step: 5, target: 150, base: 120, end: "hold" };
  assert.equal(T.trainerNext({ bpm: 133, dir: 1 }, cfg).bpm, 138);
  assert.equal(T.trainerNext({ bpm: 149, dir: 1 }, cfg).bpm, 150);
  assert.equal(T.trainerNext({ bpm: 170, dir: 1 }, cfg).held, true, "already past the target: nothing to do");
  assert.throws(() => T.trainerNext({ bpm: 100, dir: 1 }, { step: 0, target: 120, base: 100, end: "hold" }), T.TimingError);
});

// ---- song form (formPlan) ----
const sec = (bars, bpm, extra = {}) => ({ bars, bpm, meter: T.makeMeter(4, 4), ...extra });

test("a song form plays its sections one after the other", () => {
  // 120 BPM: 2 s a bar; 240 BPM: 1 s a bar
  const plan = T.formPlan([sec(2, 120), sec(3, 240)]);
  assert.equal(plan.endTime, 2 * 2 + 3 * 1);
  const clicks = plan.eventsIn(0, 7).map((e) => Math.round(e.time * 1e6) / 1e6);
  assert.deepEqual(clicks, [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.25, 4.5, 4.75, 5, 5.25, 5.5, 5.75, 6, 6.25, 6.5, 6.75]);
  assert.deepEqual(T.formStarts([sec(2, 120), sec(3, 240), sec(1, 100)]), [0, 2, 5]);
  assert.equal(plan.eventsIn(0, 7).find((e) => e.time === 4).level, T.LEVEL.downbeat, "each section starts on a downbeat");
});

test("a song form changes meter between sections", () => {
  const plan = T.formPlan([sec(1, 120), { bars: 2, bpm: 120, meter: T.makeMeter(3, 4) }]);
  assert.equal(plan.endTime, 2 + 2 * 1.5);
  const bars = plan.eventsIn(0, 5).filter((e) => e.level === T.LEVEL.downbeat).map((e) => e.time);
  assert.deepEqual(bars, [0, 2, 3.5]);
});

test("a section ramps its tempo a step every beat and ends on its last tempo", () => {
  const segments = T.formSegments([sec(2, 100, { bpmEnd: 160 })]);
  assert.equal(segments.length, 8, "one segment per beat while the tempo changes");
  assert.equal(segments[0].tempo.bpm, 100);
  assert.equal(segments[7].tempo.bpm, 160);
  assert.ok(segments.every((s, i) => i === 0 || s.tempo.bpm > segments[i - 1].tempo.bpm));
  const plan = T.formPlan([sec(2, 100, { bpmEnd: 160 }), sec(1, 160)]);
  const bars = plan.eventsIn(0, 20).filter((e) => e.level === T.LEVEL.downbeat);
  assert.deepEqual(bars.map((e) => e.bar), [0, 1, 2], "bar lines stay on whole bars through the ramp");
  // the next section starts right after the last beat of the ramp, at its own tempo
  const gaps = plan.eventsIn(0, 20).map((e, i, a) => (i ? e.time - a[i - 1].time : null)).filter((g) => g !== null);
  assert.ok(gaps[0] > gaps[6], "the click speeds up through the ramp");
  assert.ok(Math.abs(gaps[gaps.length - 1] - 60 / 160) < 1e-9);
  assert.ok(Math.abs(gaps[6] - 60 / 150) < 0.02 || gaps[6] < gaps[0], "last ramp beat is near the end tempo");
});

test("a ramp works in compound and odd meters and slows down too", () => {
  const six8 = { bars: 2, bpm: 60, bpmEnd: 90, meter: T.makeMeter(6, 8) };
  const segs = T.formSegments([six8]);
  assert.equal(segs.length, 4, "6/8 counts two dotted-quarter beats a bar");
  assert.equal(segs[0].tempo.beatUnit, 3 / 8);
  const rit = T.formPlan([{ bars: 2, bpm: 140, bpmEnd: 100, meter: T.makeMeter(7, 8, [2, 2, 3]), subdivision: 2 }]);
  assert.ok(rit.endTime > 2 * 7 * (60 / 140) / 2 * 0.99 && Number.isFinite(rit.endTime));
  assert.equal(rit.eventsIn(0, rit.endTime).length, 2 * 7 * 2);
});

test("a form with a count-in, gaps and windows that never repeat or skip", () => {
  const sections = [sec(2, 120, { bpmEnd: 140 }), sec(2, 90, { subdivision: 2 })];
  const plan = T.formPlan(sections, { countInBars: 1, gaps: { mode: "cycle", play: 1, mute: 1 } });
  const whole = plan.eventsIn(0, plan.endTime);
  const chunked = [];
  for (let t = 0; t < plan.endTime; t += 0.173) chunked.push(...plan.eventsIn(t, Math.min(plan.endTime, t + 0.173)));
  assert.deepEqual(chunked.map((e) => e.time), whole.map((e) => e.time));
  assert.equal(whole[0].role, "countIn");
  assert.ok(whole.filter((e) => e.role === "music").every((e) => e.bar >= 0 && e.bar < 4));
  assert.throws(() => T.formPlan([]), T.TimingError);
  assert.throws(() => T.formSegments([sec(0, 120)]), T.TimingError);
});
