/*
 * Practice progress (D-052): turns the practice data POCKET already keeps (time played per day,
 * routine sessions with the tempo you could play cleanly, timing-feedback runs) into the numbers
 * and series the Progress view draws. Pure functions; dates are local calendar days ("YYYY-MM-DD").
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PocketProgress = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const DAY_MS = 86400000;
  const pad = (n) => String(n).padStart(2, "0");

  /** Local calendar day of a Date as "YYYY-MM-DD". */
  function dayKey(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  /** The Date (local noon, so daylight-saving shifts cannot change the day) for a day key. */
  function dayDate(key) {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y, m - 1, d, 12);
  }
  /** The day key `n` days before (or after, with a negative n) `key`. */
  function shiftDay(key, n) {
    return dayKey(new Date(dayDate(key).getTime() - n * DAY_MS));
  }

  /** `days` plus `seconds` on `key`, keeping only the newest `keep` days. Returns a new object. */
  function addSeconds(days, key, seconds, keep = 400) {
    if (!(seconds > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return { ...days };
    const out = { ...days, [key]: Math.round(((days[key] || 0) + seconds) * 10) / 10 };
    const keys = Object.keys(out).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - keep))) delete out[k];
    return out;
  }

  /** The last `n` days ending at `today`, oldest first: [{ key, seconds, weekday (0 = Sunday) }]. */
  function lastDays(days, n, today) {
    const out = [];
    for (let i = n - 1; i >= 0; i--) {
      const key = shiftDay(today, i);
      out.push({ key, seconds: days[key] || 0, weekday: dayDate(key).getDay() });
    }
    return out;
  }

  /** Seconds in the 7 days ending today and in the 7 days before that. */
  function weekTotals(days, today) {
    const sum = (from, count) => lastDays(days, count + from, today).slice(0, count).reduce((a, d) => a + d.seconds, 0);
    return { thisWeek: sum(0, 7), lastWeek: sum(7, 7) };
  }

  /**
   * Days in a row with at least `minSeconds` of practice. The current streak runs to today, or to
   * yesterday when you have not played yet today (it is not broken until the day is over).
   */
  function streaks(days, today, minSeconds = 60) {
    const played = (key) => (days[key] || 0) >= minSeconds;
    let current = 0;
    let key = played(today) ? today : shiftDay(today, 1);
    while (played(key)) { current++; key = shiftDay(key, 1); }
    let best = 0, run = 0, prev = null;
    for (const k of Object.keys(days).sort()) {
      if (!played(k)) continue;
      run = prev !== null && shiftDay(k, 1) === prev ? run + 1 : 1;
      prev = k;
      if (run > best) best = run;
    }
    return { current, best: Math.max(best, current) };
  }

  /**
   * The clean tempo you reached in each routine, oldest first. sessions: newest first, as POCKET keeps
   * them: [{ date (ISO), routine, cleanTempo, kind }]. Returns Map name -> [{ date, tempo }].
   */
  function cleanSeries(sessions) {
    const out = new Map();
    for (const s of sessions.slice().reverse()) {
      if (!s || !s.routine || !Number.isFinite(s.cleanTempo)) continue;
      if (!out.has(s.routine)) out.set(s.routine, []);
      out.get(s.routine).push({ date: s.date, tempo: s.cleanTempo });
    }
    return out;
  }
  /** first, latest, best and the change from first to latest for a clean-tempo series. */
  function seriesSummary(series) {
    if (!series.length) return null;
    const tempos = series.map((p) => p.tempo);
    return { n: series.length, first: tempos[0], latest: tempos[tempos.length - 1], best: Math.max(...tempos), change: tempos[tempos.length - 1] - tempos[0] };
  }

  /** The timing-feedback log, oldest first, with averages over the whole list: { runs, avgSd, avgPocket, avgMean }. */
  function timingSeries(log) {
    const runs = log.filter((x) => x && Number.isFinite(x.mean) && Number.isFinite(x.sd)).slice().reverse();
    const avg = (f) => (runs.length ? runs.reduce((a, r) => a + f(r), 0) / runs.length : 0);
    return { runs, avgSd: avg((r) => r.sd), avgPocket: avg((r) => r.pocket || 0), avgMean: avg((r) => r.mean) };
  }

  /** "1 h 05 min", "42 min", "6 min", "<1 min" for a number of seconds. */
  function minutesText(seconds) {
    const m = Math.round(seconds / 60);
    if (seconds > 0 && m < 1) return "<1 min";
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)} h ${pad(m % 60)} min`;
  }

  return { dayKey, dayDate, shiftDay, addSeconds, lastDays, weekTotals, streaks, cleanSeries, seriesSummary, timingSeries, minutesText };
});
