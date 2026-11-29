"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../src/progress.js");

test("day keys are local calendar days and shift across month and year ends", () => {
  assert.equal(P.dayKey(new Date(2026, 10, 29, 23, 59)), "2026-11-29");
  assert.equal(P.dayKey(new Date(2026, 0, 1, 0, 1)), "2026-01-01");
  assert.equal(P.shiftDay("2026-03-01", 1), "2026-02-28");
  assert.equal(P.shiftDay("2026-01-01", 1), "2025-12-31");
  assert.equal(P.shiftDay("2026-12-31", -1), "2027-01-01");
  assert.equal(P.shiftDay("2026-11-29", 0), "2026-11-29");
});

test("daylight-saving changes do not skip or repeat a day", () => {
  // US spring forward 2026-03-08 and fall back 2026-11-01
  assert.equal(P.shiftDay("2026-03-09", 1), "2026-03-08");
  assert.equal(P.shiftDay("2026-03-08", 1), "2026-03-07");
  assert.equal(P.shiftDay("2026-11-02", 1), "2026-11-01");
  assert.equal(P.shiftDay("2026-11-01", 1), "2026-10-31");
  const span = P.lastDays({}, 40, "2026-11-29").map((d) => d.key);
  assert.equal(new Set(span).size, 40);
});

test("adding seconds accumulates per day and keeps only the newest days", () => {
  let d = {};
  d = P.addSeconds(d, "2026-11-29", 90);
  d = P.addSeconds(d, "2026-11-29", 30.04);
  assert.equal(d["2026-11-29"], 120);
  assert.deepEqual(P.addSeconds(d, "2026-11-30", 0), d, "nothing added for zero");
  assert.deepEqual(P.addSeconds(d, "yesterday", 50), d, "bad keys are ignored");
  let many = {};
  for (let i = 0; i < 10; i++) many = P.addSeconds(many, P.shiftDay("2026-11-29", i), 60, 5);
  assert.equal(Object.keys(many).length, 5);
  assert.ok(many["2026-11-29"] && !many["2026-11-20"]);
});

test("last days are oldest first with zeros for days off", () => {
  const days = { "2026-11-29": 600, "2026-11-27": 1200 };
  const last = P.lastDays(days, 4, "2026-11-29");
  assert.deepEqual(last.map((d) => d.key), ["2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"]);
  assert.deepEqual(last.map((d) => d.seconds), [0, 1200, 0, 600]);
  assert.equal(last[3].weekday, 0, "29 November 2026 is a Sunday");
});

test("week totals compare the last 7 days with the 7 before", () => {
  const days = {};
  for (let i = 0; i < 7; i++) days[P.shiftDay("2026-11-29", i)] = 600;       // 70 min this week
  for (let i = 7; i < 14; i++) days[P.shiftDay("2026-11-29", i)] = 300;      // 35 min last week
  days[P.shiftDay("2026-11-29", 20)] = 9999;                                  // older: not counted
  assert.deepEqual(P.weekTotals(days, "2026-11-29"), { thisWeek: 4200, lastWeek: 2100 });
  assert.deepEqual(P.weekTotals({}, "2026-11-29"), { thisWeek: 0, lastWeek: 0 });
});

test("streaks: current runs to today or yesterday, a gap breaks it, best is kept", () => {
  const mk = (...keys) => Object.fromEntries(keys.map((k) => [k, 300]));
  const today = "2026-11-29";
  assert.deepEqual(P.streaks(mk("2026-11-29", "2026-11-28", "2026-11-27"), today), { current: 3, best: 3 });
  assert.deepEqual(P.streaks(mk("2026-11-28", "2026-11-27"), today), { current: 2, best: 2 }, "not broken until today is over");
  assert.deepEqual(P.streaks(mk("2026-11-27", "2026-11-26"), today), { current: 0, best: 2 }, "yesterday missed too");
  assert.deepEqual(P.streaks(mk("2026-11-29", "2026-11-27", "2026-11-26", "2026-11-25", "2026-11-24"), today), { current: 1, best: 4 });
  assert.deepEqual(P.streaks({ "2026-11-29": 30 }, today), { current: 0, best: 0 }, "under a minute does not count");
  assert.deepEqual(P.streaks({}, today), { current: 0, best: 0 });
  assert.equal(P.streaks(mk("2026-12-31", "2027-01-01", "2027-01-02"), "2027-01-02").current, 3, "across the year end");
});

test("clean tempo series per routine, oldest first, with a summary", () => {
  const sessions = [ // newest first, as POCKET keeps them
    { date: "2026-11-28T10:00:00Z", routine: "Double-pedal control", cleanTempo: 145 },
    { date: "2026-11-27T10:00:00Z", routine: "Rudiments", cleanTempo: 100 },
    { date: "2026-11-25T10:00:00Z", routine: "Double-pedal control", cleanTempo: 140 },
    { date: "2026-11-22T10:00:00Z", routine: "Double-pedal control", cleanTempo: null },
    { date: "2026-11-20T10:00:00Z", routine: "Double-pedal control", cleanTempo: 135 },
  ];
  const series = P.cleanSeries(sessions);
  assert.deepEqual([...series.keys()], ["Double-pedal control", "Rudiments"], "in the order each routine first appears, oldest first");
  assert.deepEqual(series.get("Double-pedal control").map((p) => p.tempo), [135, 140, 145]);
  assert.deepEqual(P.seriesSummary(series.get("Double-pedal control")), { n: 3, first: 135, latest: 145, best: 145, change: 10 });
  assert.equal(P.seriesSummary([]), null);
  assert.deepEqual(P.seriesSummary([{ date: "x", tempo: 90 }, { date: "y", tempo: 80 }]), { n: 2, first: 90, latest: 80, best: 90, change: -10 });
});

test("timing series: oldest first with averages", () => {
  const log = [{ mean: 4, sd: 10, pocket: 80 }, { mean: 8, sd: 14, pocket: 60 }, { mean: "x", sd: 1 }];
  const t = P.timingSeries(log);
  assert.equal(t.runs.length, 2);
  assert.equal(t.runs[0].mean, 8, "the log is newest first, so the older run comes first");
  assert.equal(t.avgSd, 12);
  assert.equal(t.avgPocket, 70);
  assert.equal(P.timingSeries([]).avgSd, 0);
});

test("minutes read in plain words", () => {
  assert.equal(P.minutesText(0), "0 min");
  assert.equal(P.minutesText(20), "<1 min");
  assert.equal(P.minutesText(60), "1 min");
  assert.equal(P.minutesText(42 * 60 + 20), "42 min");
  assert.equal(P.minutesText(65 * 60), "1 h 05 min");
  assert.equal(P.minutesText(3 * 3600), "3 h 00 min");
});
