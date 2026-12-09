/* POCKET web test — Quick Click + diagnostics.
 * Audio clock: Web Audio. A worker timer wakes the scheduler every 25 ms; the
 * scheduler asks the immutable PlaybackPlan for events in a 150 ms lookahead
 * window and schedules preloaded buffers at exact AudioContext times.
 * UI timers never decide when a click sounds. */
(function () {
  "use strict";
  const T = window.PocketTiming;
  const L = T.LEVEL;

  const LOOKAHEAD = 0.15;   // seconds scheduled ahead (plan §06: start at 100–200 ms)
  const TICK_MS = 25;
  const START_DELAY = 0.12; // first click this long after Start when audio still has to wake up (D-053)
  let lastPress = -1e9;
  for (const ev of ["pointerdown", "keydown", "click"]) addEventListener(ev, () => { if (performance.now() - lastPress > 50) lastPress = performance.now(); }, true);
  const START_DELAY_WARM = 0.008; // ...and when it is already running, so Start is felt at once
  const READY_IDLE_MS = window.POCKET_READY_MS || 180000; // "keep audio ready" lets go after this long unused
  const MIN_LEAD = 0.003;   // never schedule closer than this to "now"
  const IS_PWA = window.POCKET_PWA === true;

  /** Which browser and engine this is. Every browser on iPad (Chrome included) runs WebKit. */
  function detectBrowser() {
    const ua = navigator.userAgent;
    const ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const device = ios ? (/iPhone|iPod/.test(ua) ? "iPhone" : "iPad") : /Android/.test(ua) ? "Android" : "computer";
    let name;
    if (ios) name = /CriOS/.test(ua) ? "Chrome" : /FxiOS/.test(ua) ? "Firefox" : /EdgiOS/.test(ua) ? "Edge" : "Safari";
    else name = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Unknown browser";
    const engine = ios || name === "Safari" ? "WebKit" : name === "Firefox" ? "Gecko" : "Blink";
    return { name, device, ios, engine, label: `${name} on ${device === "computer" ? "a computer" : device} (${engine})` };
  }
  const BROWSER = detectBrowser();
  function installSteps() {
    if (BROWSER.ios && BROWSER.name === "Chrome") return "In Chrome, tap the Share icon in the address bar → Add to Home Screen";
    if (BROWSER.ios && BROWSER.name === "Safari") return "In Safari, tap Share → Add to Home Screen";
    if (BROWSER.ios) return "Use the browser's Share menu → Add to Home Screen";
    if (BROWSER.device === "Android") return `In ${BROWSER.name}, tap the ⋮ menu → Add to Home screen`;
    if (BROWSER.name === "Chrome" || BROWSER.name === "Edge") return `In ${BROWSER.name}, use the install icon in the address bar (or menu → Install POCKET)`;
    return "Install it from the browser menu if offered";
  }

  const METERS = [
    { id: "4/4", num: 4, den: 4 },
    { id: "3/4", num: 3, den: 4 },
    { id: "2/4", num: 2, den: 4 },
    { id: "5/4", num: 5, den: 4 },
    { id: "6/8", num: 6, den: 8 },
    { id: "7/8a", num: 7, den: 8, grouping: [2, 2, 3], label: "7/8", note: "2+2+3" },
    { id: "7/8b", num: 7, den: 8, grouping: [3, 2, 2], label: "7/8", note: "3+2+2" },
    { id: "9/8", num: 9, den: 8 },
    { id: "12/8", num: 12, den: 8 },
  ];
  // Custom meters describe themselves in their id ("c:7/16:3+2+2", see timing.js), so a
  // preset, routine or groove can hold one without a lookup table. The ones a player has
  // built are kept in `userMeters` only so they show up as chips.
  const customMeterCache = new Map();
  function findMeter(id) {
    const builtin = METERS.find((m) => m.id === id);
    if (builtin) return builtin;
    if (!customMeterCache.has(id)) {
      const p = T.parseCustomMeterId(id);
      customMeterCache.set(id, p ? {
        id, num: p.num, den: p.den, grouping: p.grouping, custom: true, label: `${p.num}/${p.den}`,
        note: p.grouping.every((g) => g === 1) ? "" : p.grouping.join("+"),
      } : null);
    }
    return customMeterCache.get(id);
  }
  /** Id for a meter: the built-in chip when one matches, otherwise a custom id. */
  function meterIdFor(num, den, grouping) {
    const key = grouping.join("+");
    const builtin = METERS.find((m) => m.num === num && m.den === den && (m.grouping || T.defaultGrouping(num, den)).join("+") === key);
    return builtin ? builtin.id : T.customMeterId(num, den, grouping);
  }
  const USER_METER_MAX = 12;
  const FORM_MAX_SECTIONS = 32;
  const FORM_MAX_BARS = 256;
  const SUBDIVISIONS = [1, 2, 3, 4, 5, 6, 7];
  const COUNT_IN_MODES = [{ id: "every", label: "Every start" }, { id: "first", label: "First start only" }, { id: "off", label: "Off" }];
  const COUNT_IN_BARS = [1, 2];
  const CONCEPTS = [
    { id: "a", label: "A · Studio", name: "Studio instrument", note: "Graphite and amber, flat modules, workspace rail" },
    { id: "b", label: "B · Workshop", name: "Analog workshop", note: "Warm hardware, ivory labels, indicator lamps, tempo dial" },
    { id: "c", label: "C · Stage", name: "Minimal stage", note: "Huge numbers, big keys, nothing else on screen" },
    { id: "d", label: "D · Console", name: "Hardware console (owner reference)", note: "Green display, coloured keys, knob, status strip" },
  ];
  // Where a tempo change lands while playing. "now" = the next click (owner, 2026-11-26).
  const TEMPO_CHANGE = [{ id: "now", label: "Immediately" }, { id: "beat", label: "Next beat" }, { id: "bar", label: "Next bar" }];
  const SND = window.PocketSounds;
  const ONSET = window.PocketOnset;
  const FEEDBACK = window.PocketFeedback;
  const PROGRESS = window.PocketProgress;
  // Recorded kits (CC0 samples bundled by web/build.mjs) first, then synthesized ones.
  const SAMPLE_KITS = (window.POCKET_SAMPLE_KITS || []).map((k) => ({ ...k, recorded: true }));
  const SYNTH_KITS = SND.KITS.map((k) => ({ ...k, recorded: false }));
  const SOUNDS = SAMPLE_KITS.concat(SYNTH_KITS);
  /** Sounds you added (Settings › Sound › Your sounds), loaded from IndexedDB after start-up. */
  let userKits = [];
  const allSounds = () => SOUNDS.concat(userKits);
  const isUserSoundId = (id) => typeof id === "string" && id.startsWith("user-");
  const CYCLE = [L.downbeat, L.group, L.normal, L.muted];

  const CHECKS = [
    {
      id: "steady", title: "1 · Steady for 30 minutes",
      text: "Wired headphones, your practice tempo, screen on. Let it run 30 minutes. It passes if it sounds steady and Missed clicks stays at 0. To compare browsers, run the checks in each one (Safari, Chrome) and copy a report from each.",
      rows: [
        { id: "steady", label: "30-minute run", options: ["Not tried", "Steady, 0 missed", "Heard a glitch", "Missed clicks"] },
        { id: "ladder", label: "Practice ladder runs start to finish with correct stage changes", options: ["Not tried", "Worked", "A stage change was wrong", "Something else (see notes)"] },
      ],
    },
    {
      id: "interrupt", title: "2 · Interruptions",
      text: "While it plays, try each one. Record what happened. The rule from the plan: it should never resume on its own.",
      rows: [
        { id: "lock", label: "Screen dims or locks (set Keep screen awake to Off first)" },
        { id: "notify", label: "A notification, timer or alarm" },
        { id: "unplug", label: "Unplug, then plug in the headphones" },
        { id: "switch", label: "Switch to another app, then come back" },
        { id: "call", label: "A call or FaceTime (optional)" },
      ].map((r) => ({ ...r, options: ["Not tried", "Kept playing", "Stopped with a message", "Stopped silently", "Something else (see notes)"] })),
    },
    {
      id: "silent", title: "3 · Silent mode",
      text: "Turn on silent mode (Control Center, or the switch on older iPads) and press Start. Then start music in another app and come back to POCKET.",
      rows: [
        { id: "silentPlays", label: "Silent mode on: the click still plays", options: ["Not tried", "Plays", "Silent", "Plays only after a second Start"] },
        { id: "silentMusic", label: "Music from another app while POCKET plays", options: ["Not tried", "Both play", "Music stopped", "POCKET went silent"] },
      ],
    },
    {
      id: "concepts", title: "4 · Design concepts",
      text: "Switch between A, B and C at the top. Use each for a real practice stretch, in daylight and at night, at your stand. Note which you'd keep.",
      rows: CONCEPTS.map((c) => ({ id: `concept-${c.id}`, label: `${c.label} (${c.name})`, options: ["Not tried", "Favourite", "Usable", "Not for me"] })),
    },
    {
      id: "offline", title: "5 · Offline from the Home Screen",
      text: `Needs the hosted home-screen version, not this preview. ${installSteps()}. Open it once, turn on Airplane Mode, close it fully, reopen and press Start.`,
      rows: [{ id: "offline", label: "Opens and plays offline", options: ["Not tried", "Works offline", "Doesn't load", "Loads but no sound"] }],
    },
  ];

  // ---------- persistence (per-device conveniences only) ----------
  const STORE_KEY = "pocket-webtest-v1";
  function loadStore() { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; } }
  let storeLocked = false; // set while a backup is being restored, so nothing writes over it
  function saveStore() {
    if (storeLocked) return;
    if (typeof renderPresetCurrent === "function" && document.getElementById("preset-name")) { try { renderPresetCurrent(); } catch { /* not ready yet */ } }
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        // While the trainer is running the tempo moves; what is kept is the one it started from.
        bpm: eng.trainer ? eng.trainer.base : eng.form ? eng.form.base : settings.bpm, meterId: settings.meterId, accents: settings.accents, subdivision: settings.subdivision,
        countInMode: settings.countInMode, countInBars: settings.countInBars, tempoChange: settings.tempoChange, tempoChangeV: 2, sound: settings.sound, volume: settings.volume,
        accentStyle: settings.accentStyle, countInSound: settings.countInSound, subVolume: settings.subVolume,
        awake: settings.awake, routeStop: settings.routeStop, playOnSilent: settings.playOnSilent, concept: settings.concept, settingsTab: settings.settingsTab,
        workspace: settings.workspace, phoneTab: settings.phoneTab, trainerOn: settings.trainerOn, trainerEvery: settings.trainerEvery, trainerAmount: settings.trainerAmount, trainerUp: settings.trainerUp, trainerTarget: settings.trainerTarget, trainerEnd: settings.trainerEnd, polyOn: settings.polyOn, polyNotes: settings.polyNotes, polyBeats: settings.polyBeats, polySound: settings.polySound, routines, routineId, routineWorking: routineCfg, sessions, presets, presetId: settings.presetId,
        gapMode: settings.gapMode, gapPlay: settings.gapPlay, gapMute: settings.gapMute, gapPercent: settings.gapPercent, gapSeed: settings.gapSeed, gapHideLights: settings.gapHideLights, swing: settings.swing, layout: settings.layout, tempoLock: settings.tempoLock, presetNotes, userMeters, lastBackup: settings.lastBackup, formOn: settings.formOn, formSections: settings.formSections, songEnd: settings.songEnd,
        keepReady: settings.keepReady, listenOn: settings.listenOn, micSensitivity: settings.micSensitivity, micMode: settings.micMode, micLatency: settings.micLatency, micEcho: settings.micEcho, timingLog: settings.timingLog, practiceDays: settings.practiceDays, weeklyGoal: settings.weeklyGoal,
        grooveOn: settings.grooveOn, grooveId: settings.grooveId, kickVoice: settings.kickVoice, grooveLanes: settings.grooveLanes, mix: settings.mix, userGrooves, answers, notes: $("notes").value,
      }));
    } catch { /* storage unavailable: fine */ }
  }
  const stored = loadStore();
  /** Custom meters the player saved (ids), shown after the built-in chips. */
  let userMeters = Array.isArray(stored.userMeters) ? [...new Set(stored.userMeters.filter((id) => typeof id === "string" && id.startsWith("c:") && findMeter(id)))].slice(0, USER_METER_MAX) : [];

  // Steps follow the drum-machine convention (Roger Linn / Akai MPC): 50 straight,
  // 54–70 in steps of 4, 67 ≈ exact triplet feel (2:1), 75 the usual maximum.
  const SWING_CHOICES_IDS = [50, 54, 58, 62, 67, 70, 75];
  // Earlier builds used 55, 60 and 72; map them to the nearest standard step.
  const SWING_LEGACY = { 55: 54, 60: 58, 72: 70 };
  const settings = {
    bpm: clampBpm(stored.bpm ?? 120),
    meterId: findMeter(stored.meterId) ? stored.meterId : "4/4",
    accents: Array.isArray(stored.accents) ? stored.accents : null,
    subdivision: SUBDIVISIONS.includes(stored.subdivision) ? stored.subdivision : 1,
    // Count-in: when it plays (every start incl. resume / first start after opening / off) and how long.
    countInMode: COUNT_IN_MODES.some((m) => m.id === stored.countInMode) ? stored.countInMode : stored.countIn === 0 ? "off" : "every",
    countInBars: COUNT_IN_BARS.includes(stored.countInBars) ? stored.countInBars : COUNT_IN_BARS.includes(stored.countIn) ? stored.countIn : 1,
    // Where a tempo change lands while playing (Docs/UX.md O-1): next beat by default.
    // "beat" was the previous default; move it to the new default once.
    tempoChange: stored.tempoChangeV === 2 && TEMPO_CHANGE.some((t) => t.id === stored.tempoChange) ? stored.tempoChange
      : stored.tempoChange === "bar" ? "bar" : "now",
    // A sound you added loads a moment later (IndexedDB); keep its id until then.
    sound: SOUNDS.some((s) => s.id === stored.sound) || isUserSoundId(stored.sound) ? stored.sound : "wood",
    accentStyle: SND.ACCENT_STYLES.some((a) => a.id === stored.accentStyle) ? stored.accentStyle : "pitch",
    countInSound: SND.COUNT_IN_SOUNDS.some((c) => c.id === stored.countInSound) ? stored.countInSound : "sticks",
    subVolume: Number.isFinite(stored.subVolume) ? stored.subVolume : 55,
    volume: Number.isFinite(stored.volume) ? stored.volume : 60,
    awake: ["off", "playing", "always"].includes(stored.awake) ? stored.awake : stored.wake === false ? "off" : "always",
    routeStop: stored.routeStop ?? true,
    // Play even when the iPad is on silent (owner requirement). On by default.
    playOnSilent: stored.playOnSilent ?? true,
    // Visual concept being compared (plan §04): a Studio, b Workshop, c Stage.
    // Owner's choice for now (2026-11-27): D · Console. A full redesign is planned.
    concept: CONCEPTS.some((c) => c.id === stored.concept) ? stored.concept : "d",
    settingsTab: ["click", "sound", "look", "ipad", "test"].includes(stored.settingsTab) ? stored.settingsTab : "click",
    workspace: stored.workspace === "practice" ? "practice" : "click",
    lastBackup: typeof stored.lastBackup === "string" ? stored.lastBackup : null,
    // Start instantly (D-053): hold the audio ready between runs, and let go after a few idle minutes.
    keepReady: stored.keepReady !== false,
    // Timing feedback (D-051): the microphone listens while the click plays.
    listenOn: stored.listenOn === true,
    micSensitivity: ["low", "medium", "high"].includes(stored.micSensitivity) ? stored.micSensitivity : "medium",
    micMode: stored.micMode === "speaker" ? "speaker" : "headphones",
    micLatency: Number.isFinite(stored.micLatency) && stored.micLatency >= 0 && stored.micLatency <= 500 ? stored.micLatency : null,
    micEcho: Number.isFinite(stored.micEcho) && stored.micEcho > 0 ? stored.micEcho : null,
    timingLog: Array.isArray(stored.timingLog) ? stored.timingLog.filter((x) => x && Number.isFinite(x.mean) && Number.isFinite(x.n)).slice(0, 100) : [],
    // Practice progress (D-052): seconds played per local day, and a weekly goal in minutes (0 = none).
    practiceDays: stored.practiceDays && typeof stored.practiceDays === "object" ? Object.fromEntries(Object.entries(stored.practiceDays).filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && Number.isFinite(v) && v > 0)) : {},
    weeklyGoal: [0, 60, 120, 180, 300].includes(stored.weeklyGoal) ? stored.weeklyGoal : 0,
    // Song form (D-050): sections with their own bars, tempo and meter, played one after the other.
    formOn: stored.formOn === true,
    formSections: cleanSections(stored.formSections),
    songEnd: ["stop", "wait", "next"].includes(stored.songEnd) ? stored.songEnd : "stop",
    // Tempo trainer (D-048): every `trainerEvery` bars the tempo moves `trainerAmount` BPM up or down toward `trainerTarget`.
    trainerOn: stored.trainerOn === true,
    trainerEvery: Number.isInteger(stored.trainerEvery) && stored.trainerEvery >= 1 && stored.trainerEvery <= 64 ? stored.trainerEvery : 4,
    trainerAmount: Number.isInteger(stored.trainerAmount) && stored.trainerAmount >= 1 && stored.trainerAmount <= 50 ? stored.trainerAmount : 4,
    trainerUp: stored.trainerUp !== false,
    trainerTarget: Number.isFinite(stored.trainerTarget) && stored.trainerTarget >= 20 && stored.trainerTarget <= 300 ? Math.round(stored.trainerTarget) : 160,
    trainerEnd: ["hold", "stop", "bounce"].includes(stored.trainerEnd) ? stored.trainerEnd : "hold",
    // Cross rhythm (D-047): `polyNotes` evenly spaced notes in the time of `polyBeats` beats, restarted each bar.
    polyOn: stored.polyOn === true,
    polyNotes: Number.isInteger(stored.polyNotes) && stored.polyNotes >= 1 && stored.polyNotes <= 16 ? stored.polyNotes : 3,
    polyBeats: Number.isInteger(stored.polyBeats) && stored.polyBeats >= 1 && stored.polyBeats <= 16 ? stored.polyBeats : 4,
    polySound: typeof stored.polySound === "string" ? stored.polySound : "agogo",
    // iPhone layout: which Click-workspace tab is showing (D-044).
    phoneTab: ["now", "songs", "groove"].includes(stored.phoneTab) ? stored.phoneTab : "now",
    // Gap click (plan §07): off / cycle (play N bars, M silent) / random (seeded).
    gapMode: ["off", "cycle", "random"].includes(stored.gapMode) ? stored.gapMode : "off",
    gapPlay: Number.isInteger(stored.gapPlay) ? stored.gapPlay : 2,
    gapMute: Number.isInteger(stored.gapMute) ? stored.gapMute : 2,
    gapPercent: [10, 20, 30, 40, 50].includes(stored.gapPercent) ? stored.gapPercent : 30,
    gapSeed: Number.isInteger(stored.gapSeed) ? stored.gapSeed : Math.floor(1000 + Math.random() * 9000),
    gapHideLights: stored.gapHideLights ?? true,
    swing: SWING_CHOICES_IDS.includes(SWING_LEGACY[stored.swing] ?? stored.swing) ? (SWING_LEGACY[stored.swing] ?? stored.swing) : 50,
    // Layout: "dense" command centre (default, owner 2026-11-27) or "clean".
    layout: stored.layout === "clean" ? "clean" : "dense",
    tempoLock: stored.tempoLock === true,
    presetId: typeof stored.presetId === "string" ? stored.presetId : Array.isArray(stored.presets) ? null : "p-quick",
  };
  const answers = stored.answers || {};

  // Practice routines (plan §07). Two kinds:
  //   ladder:        start → top tempo in steps, one subdivision
  //   subdivisions:  one tempo, a list of subdivisions in turn
  // Each routine owns its meter, accents and gap click. `routineCfg` is the
  // working copy of the selected routine; Save as new / Update write it back.
  const STARTER_ROUTINES = [
    { id: "r-pedal", name: "Double-pedal control", note: "Plan's first routine. Eighths, short rests.", kind: "ladder", start: 130, step: 5, top: 160, play: 30, rest: 15, subdivision: 2, subs: [2], meterId: "4/4", accents: null, gaps: "off" },
    { id: "r-rudiments", name: "Rudiments with gap click", note: "Sixteenths; about a quarter of bars drop out.", kind: "ladder", start: 90, step: 10, top: 130, play: 45, rest: 15, subdivision: 4, subs: [4], meterId: "4/4", accents: null, gaps: "random25" },
    { id: "r-mallets", name: "Four-mallet subdivisions", note: "One tempo; eighths, triplets, sixteenths, sextuplets.", kind: "subdivisions", start: 72, step: 4, top: 72, play: 40, rest: 15, subdivision: 2, subs: [2, 3, 4, 6], meterId: "4/4", accents: null, gaps: "off" },
    { id: "r-independence", name: "Independence, quiet backbeat", note: "Click only on 2 and 4.", kind: "ladder", start: 80, step: 10, top: 110, play: 60, rest: 15, subdivision: 1, subs: [1], meterId: "4/4", accents: [0, 2, 0, 2], gaps: "off" },
    { id: "r-excerpt", name: "Excerpt tempo ladder", note: "Work up to performance tempo: set Top to your target.", kind: "ladder", start: 96, step: 6, top: 132, play: 45, rest: 20, subdivision: 1, subs: [1], meterId: "4/4", accents: null, gaps: "off" },
  ];
  const ROUTINE_GAPS = [
    { id: "off", label: "Off" }, { id: "random15", label: "Random 15%" }, { id: "random25", label: "Random 25%" },
    { id: "random40", label: "Random 40%" }, { id: "bars31", label: "Bars 3 + 1" }, { id: "bars22", label: "Bars 2 + 2" },
  ];
  const routines = Array.isArray(stored.routines) ? stored.routines : STARTER_ROUTINES.map((r) => ({ ...r }));
  if (!Array.isArray(stored.routines) && stored.routine && typeof stored.routine === "object") {
    // Earlier versions had one ladder; keep its values in the double-pedal routine.
    const old = stored.routine;
    Object.assign(routines[0], Object.fromEntries(["start", "step", "top", "play", "rest", "subdivision"].filter((k) => Number.isFinite(old[k])).map((k) => [k, old[k]])));
    routines[0].subs = [routines[0].subdivision];
  }
  let routineId = routines.some((r) => r.id === stored.routineId) ? stored.routineId : routines[0]?.id ?? null;
  const routineCfg = { ...(routines.find((r) => r.id === routineId) || STARTER_ROUTINES[0]), ...(stored.routineWorking && stored.routineWorking.id === routineId ? stored.routineWorking : {}) };
  // Saved sessions live on this device only (a repository comes later, plan §08).
  const sessions = Array.isArray(stored.sessions) ? stored.sessions.slice(0, 200) : [];

  // Presets: named Quick Click setups (plan §08 "Preset"). Starter examples are
  // added once and can be deleted.
  // Notes per preset ("song"), kept apart from the preset values so editing them
  // never marks a preset as edited.
  const presetNotes = stored.presetNotes && typeof stored.presetNotes === "object" ? stored.presetNotes : {};
  const PRESET_FIELDS = ["bpm", "meterId", "accents", "subdivision", "swing", "sound", "countInMode", "countInBars", "gapMode", "gapPlay", "gapMute", "gapPercent", "gapSeed", "grooveOn", "grooveId", "grooveLanes", "mix", "polyOn", "polyNotes", "polyBeats", "polySound", "trainerOn", "trainerEvery", "trainerAmount", "trainerUp", "trainerTarget", "trainerEnd", "formOn", "formSections"];
  const presets = Array.isArray(stored.presets) ? stored.presets : [
    { id: "p-quick", name: "Quick Click", bpm: 120, meterId: "4/4", accents: null, subdivision: 1, sound: "wood", countInMode: "every", countInBars: 1 },
    { id: "p-pedal", name: "Double pedal eighths", bpm: 130, meterId: "4/4", accents: null, subdivision: 2, sound: "wood", countInMode: "every", countInBars: 1 },
    { id: "p-seven", name: "7/8 (2+2+3) groove", bpm: 220, meterId: "7/8a", accents: null, subdivision: 1, sound: "clave", countInMode: "every", countInBars: 1 },
  ];

  // ---------- engine state ----------
  const eng = {
    status: "idle",          // idle | countIn | playing | paused | interrupted
    ctx: null, master: null, buffers: null,
    plan: null, scheduledUntil: 0, sources: new Set(), visual: [],
    pending: null, queued: null, nowNote: null,
    hasStarted: false, barOffset: 0, elapsedBefore: 0, inGap: false,
    soundingPattern: null, catchingUp: false,
    worker: null, fallbackTimer: null, lastTick: 0,
    wakeLock: null, runStartPerf: 0, hiddenAt: null, missedAtHide: 0,
    bus: null, drums: null, grooveVisual: [], openHat: null, polyVisual: [], polyCfg: null, polyNext: null, trainer: null, form: null, creditFrom: 0,
    clockRef: null, currentUnit: -1, currentRole: null, currentBar: null, countInBars: 0,
  };
  const stats = freshStats();
  function freshStats() {
    return {
      scheduled: 0, missed: 0, missEvents: 0, worstGapVisible: 0, worstGapHidden: 0,
      minHeadroom: Infinity, driftPpm: null, runSeconds: 0, starts: 0, interruptions: 0,
    };
  }

  const $ = (id) => document.getElementById(id);

  // ---------- model helpers ----------
  function clampBpm(v) { return Math.min(T.TEMPO_MAX, Math.max(T.TEMPO_MIN, Math.round(v * 100) / 100)); }
  function meterDef() { return findMeter(settings.meterId) || METERS[0]; }
  function currentMeter() { const d = meterDef(); return T.makeMeter(d.num, d.den, d.grouping); }
  function currentAccents(meter) {
    return settings.accents && settings.accents.length === meter.num ? settings.accents : T.defaultAccents(meter);
  }
  function currentPattern() {
    const meter = currentMeter();
    return T.makePattern({ meter, subdivision: settings.subdivision, accents: currentAccents(meter), swing: settings.swing });
  }
  // Swing (plan §07): only for paired subdivisions; the off-note moves later.
  const SWING_CHOICES = [
    { id: 50, label: "Straight", note: "50%" }, { id: 54, label: "Light", note: "54%" }, { id: 58, label: "Relaxed", note: "58%" },
    { id: 62, label: "Medium", note: "62%" }, { id: 67, label: "Triplet", note: "67%" }, { id: 70, label: "Heavy", note: "70%" },
    { id: 75, label: "Max", note: "75%" },
  ];
  const swingApplies = () => T.SWING_SUBDIVISIONS.includes(settings.subdivision) || settings.grooveOn === true;
  function currentTempo() { return T.makeTempo(settings.bpm, currentMeter().defaultBeatUnit); }
  function glyphFor(beatUnit) {
    if (Math.abs(beatUnit - 3 / 8) < 1e-9) return "♩.";
    if (Math.abs(beatUnit - 1 / 8) < 1e-9) return "♪";
    return "♩";
  }
  const fmtBpm = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v * 10 - Math.round(v * 10)) < 1e-9 ? 1 : 2));

  // ---------- logging ----------
  const logEntries = [];
  function log(message, kind = "") {
    const t = performance.now() / 1000;
    const stamp = new Date();
    logEntries.push({ t, at: stamp.toISOString(), message, kind, status: eng.status });
    if (logEntries.length > 500) logEntries.shift();
    const li = document.createElement("li");
    const time = document.createElement("time");
    time.textContent = stamp.toTimeString().slice(0, 8);
    const span = document.createElement("span");
    span.textContent = message;
    if (kind) span.className = kind;
    li.append(time, span);
    const strip = document.getElementById("status-last");
    if (strip) strip.textContent = message;
    const list = $("log");
    list.prepend(li);
    while (list.children.length > 200) list.lastChild.remove();
  }

  let hiccupCount = 0;
  let hiccupTimer = null;
  /** Non-blocking notice; counts add up while it's showing, then it fades after 5 s. */
  function showHiccup(n) {
    hiccupCount += n;
    const el = $("hiccup");
    el.textContent = `Timing hiccup: ${hiccupCount} click${hiccupCount === 1 ? " was" : "s were"} skipped. Close other apps if it happens again.`;
    el.hidden = false;
    el.classList.remove("fading");
    clearTimeout(hiccupTimer);
    hiccupTimer = setTimeout(() => {
      el.classList.add("fading");
      hiccupTimer = setTimeout(() => { el.hidden = true; el.classList.remove("fading"); hiccupCount = 0; }, 400);
    }, 5000);
  }

  function showBanner(text) { $("banner-text").textContent = text; $("banner").hidden = false; }
  function hideBanner() { $("banner").hidden = true; }

  // ---------- sound ----------
  /**
   * A kit's voices as arrays of AudioBuffers (several takes per level for
   * recorded kits, played in rotation), built the first time the kit is used.
   * See Docs/DESIGN.md › Sounds.
   */
  const decodedSamples = {};
  function kitBuffers(id) {
    if (!eng.buffers[id]) {
      const ctx = eng.ctx;
      const meta = allSounds().find((k) => k.id === id) || SOUNDS.find((k) => k.id === "wood") || SOUNDS[0];
      const opts = { accentStyle: settings.accentStyle, countIn: settings.countInSound };
      let voices, sr;
      if (meta.recorded) {
        if (!decodedSamples[meta.id] && meta.levels) {
          decodedSamples[meta.id] = Object.fromEntries(Object.entries(meta.levels).map(([lv, takes]) => [lv, takes.map((b64) => SND.decodeWav(SND.fromBase64(b64)))]));
        }
        voices = SND.buildSampleKit(decodedSamples[meta.id], opts);
        sr = voices.sampleRate;
      } else {
        const v = SND.buildKit(meta.id, ctx.sampleRate, opts);
        voices = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, [x]]));
        sr = ctx.sampleRate;
      }
      const toBuffer = (data) => { const b = ctx.createBuffer(1, data.length, sr); b.getChannelData(0).set(data); return b; };
      eng.buffers[id] = {
        [L.downbeat]: voices.downbeat.map(toBuffer),
        [L.group]: voices.group.map(toBuffer),
        [L.normal]: voices.normal.map(toBuffer),
        [L.sub]: voices.sub.map(toBuffer),
        countIn: voices.countIn.map(toBuffer),
      };
    }
    return eng.buffers[id];
  }
  /** Next take for a level, rotating so repeated clicks aren't identical. */
  const takeCounters = {};
  function pickTake(kit, key) {
    const takes = kit[key];
    takeCounters[key] = ((takeCounters[key] || 0) + 1) % takes.length;
    return takes[takeCounters[key]];
  }
  function rebuildBuffers() {
    eng.buffers = {};
    if (eng.ctx) kitBuffers(settings.sound);
  }

  function ensureAudio() {
    if (eng.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error("this browser has no Web Audio");
    eng.ctx = new Ctx({ latencyHint: "interactive" });
    eng.master = eng.ctx.createGain();
    eng.master.gain.value = volumeGain(settings.volume);
    eng.master.connect(eng.ctx.destination);
    // Subdivisions get their own volume, adjustable live.
    eng.subGain = eng.ctx.createGain();
    eng.subGain.gain.value = Math.pow(settings.subVolume / 100, 2);
    eng.bus = {};
    for (const ch of CHANNELS) eng.bus[ch.id] = makeBus();
    eng.subGain.connect(eng.bus.click.in);
    applyMix(true);
    eng.buffers = {};
    kitBuffers(settings.sound);
    eng.ctx.addEventListener("statechange", onAudioState);
    log(`Audio ready: ${eng.ctx.sampleRate} Hz, base latency ${ms(eng.ctx.baseLatency)}, output latency ${ms(eng.ctx.outputLatency)}`, "info");
  }
  // Voices are normalized with headroom (sounds.js), so the master curve adds gain back.
  const volumeGain = (pct) => Math.pow(pct / 100, 2) * 1.8;
  const ms = (s) => (typeof s === "number" && Number.isFinite(s) ? `${(s * 1000).toFixed(1)} ms` : "n/a");

  // ---------- playing through silent mode ----------
  // iPadOS treats web audio as "ambient" by default, so silent mode mutes it.
  // Two ways to switch the page to "playback", used together:
  //  1. navigator.audioSession.type = "playback" (Safari 16.4+; may be missing in
  //     Chrome and other iPad browsers).
  //  2. A looping, inaudible <audio> track started from the Start tap. Playing a
  //     media element moves the page into playback, which Web Audio follows.
  // Playback audio can pause music playing in other apps; the test checks that.
  const silentState = { track: null, status: "off" };

  function silentTrackUrl() {
    // 1 s of 16-bit mono silence at 8 kHz as a WAV data URI.
    const rate = 8000, samples = rate, dataBytes = samples * 2;
    const buf = new ArrayBuffer(44 + dataBytes);
    const v = new DataView(buf);
    const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    str(0, "RIFF"); v.setUint32(4, 36 + dataBytes, true); str(8, "WAVE");
    str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, "data"); v.setUint32(40, dataBytes, true);
    let bin = "";
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return "data:audio/wav;base64," + btoa(bin);
  }

  function setAudioSession() {
    const wanted = typeof mic !== "undefined" && mic.node ? "play-and-record" : settings.playOnSilent ? "playback" : "auto";
    try {
      if (navigator.audioSession && navigator.audioSession.type !== wanted) {
        navigator.audioSession.type = wanted;
        log(`Audio session set to ${wanted}${wanted === "playback" ? " (plays in silent mode)" : ""}`, "info");
      }
    } catch (e) { log(`Could not set audio session: ${e.message}`, "warn"); }
  }

  /** Call from the Start/Resume tap so the browser allows playback. */
  async function startSilentTrack() {
    if (!settings.playOnSilent) { stopSilentTrack(); return; }
    if (!silentState.track) {
      const a = document.createElement("audio");
      a.src = silentTrackUrl();
      a.loop = true;
      a.preload = "auto";
      a.setAttribute("playsinline", "");
      a.setAttribute("aria-hidden", "true");
      a.addEventListener("pause", () => {
        if (silentState.status === "on" && isRunning()) log("Silent-mode track was paused by the system; silent mode may mute the click", "warn");
      });
      silentState.track = a;
      if ("mediaSession" in navigator && window.MediaMetadata) {
        try { navigator.mediaSession.metadata = new MediaMetadata({ title: "POCKET click", artist: "POCKET" }); } catch { /* optional */ }
      }
    }
    if (!silentState.track.paused) return;
    try {
      await silentState.track.play();
      silentState.status = "on";
      log("Silent-mode track playing (click plays in silent mode)", "info");
    } catch (e) {
      silentState.status = "blocked";
      log(`Silent-mode track blocked (${e.message}); relying on the audio session setting`, "warn");
    }
  }
  function stopSilentTrack() {
    if (silentState.track && !silentState.track.paused) silentState.track.pause();
    if (silentState.status === "on") silentState.status = "off";
  }
  function silentModeStatus() {
    if (!settings.playOnSilent) return "off (silent mode mutes the click)";
    const parts = [];
    if (navigator.audioSession && navigator.audioSession.type === "playback") parts.push("audio session");
    if (silentState.status === "on") parts.push("silent track");
    if (parts.length) return `on (${parts.join(" + ")})`;
    return silentState.status === "blocked" ? "track blocked; may be muted" : "on from next Start";
  }


  // ---------- transport ----------
  const isRunning = () => eng.status === "playing" || eng.status === "countIn";

  /** Count-in bars for this start, per the count-in setting (Docs/UX.md J6). */
  function countInFor(isResume) {
    if (settings.countInMode === "off") return 0;
    if (settings.countInMode === "first" && (isResume || eng.hasStarted)) return 0;
    return settings.countInBars;
  }

  async function start(isResume = false) {
    if (isRunning()) return;
    const wasWarm = audioWarm(); // decided before any waiting: is everything already awake?
    const startDelay = wasWarm ? START_DELAY_WARM : START_DELAY;
    document.documentElement.dataset.starting = "1"; // the key looks pressed at once, before audio is up
    hideBanner();
    try {
      setAudioSession();
      const track = startSilentTrack(); // same tap as Start, so the browser allows it
      ensureAudio();
      if (eng.ctx.state !== "running") await eng.ctx.resume();
      await track;
      if (eng.ctx.state !== "running") throw new Error(`audio is ${eng.ctx.state}`);
      if (!isResume) micReset();
      if (settings.listenOn && !mic.node) await openMic(true);
      const practice = settings.workspace === "practice";
      if (practice && !isResume) beginRoutine();
      const form = !practice && formActive() ? formStart(isResume) : (eng.form = null);
      const pattern = practice ? routinePattern(rt.stages[rt.resumeStage].sub) : form ? form.pattern : currentPattern();
      const tempo = practice ? routineTempo(rt.stages[rt.resumeStage].bpm) : form ? form.tempo : currentTempo();
      const countIn = practice ? 1 : countInFor(isResume);
      if (practice) buildRoutinePlan(rt.resumeStage, eng.ctx.currentTime + startDelay);
      else if (form) { eng.plan = form.build(countIn, eng.ctx.currentTime + startDelay); eng.form.endTime = eng.plan.endTime; }
      else eng.plan = T.PlaybackPlan.click({ pattern, tempo, countInBars: countIn, startTime: eng.ctx.currentTime + startDelay, gaps: currentGaps() });
      eng.scheduledUntil = eng.plan.startTime;
      stats.lastStartMs = performance.now() - lastPress < 1000 ? performance.now() - lastPress + startDelay * 1000 : null;
      eng.firstWindow = wasWarm; // first pass may play a click up to 30 ms late rather than drop it
      eng.visual = [];
      eng.polyVisual = [];
      eng.polyNext = null;
      eng.polyCfg = polySnapshot();
      if (eng.polyCfg.on) kitBuffers(eng.polyCfg.sound); // decode now, not in the middle of a bar
      startTrainer(isResume);
      eng.pending = null;
      eng.queued = null;
      eng.nowNote = null;
      if (!isResume) { eng.barOffset = 0; eng.elapsedBefore = 0; }
      if (eng.form) eng.barOffset = eng.form.allStarts[eng.form.from]; // bar numbers are the song's, also after Resume
      eng.runStartPerf = performance.now();
      eng.creditFrom = performance.now();
      eng.lastTick = performance.now();
      eng.clockRef = null;
      eng.countInBars = countIn;
      eng.currentBar = null;
      eng.soundingPattern = pattern;
      eng.hasStarted = true;
      stats.starts++;
      setStatus(countIn > 0 ? "countIn" : "playing");
      log(`${isResume ? "Resume" : "Start"} (${wasWarm ? "audio was ready" : "audio woke up"}, first click in ${Math.round(startDelay * 1000)} ms): ${fmtBpm(tempo.bpm)} BPM, ${pattern.meter.label}, subdivision ${pattern.subdivision}, count-in ${countIn}`);
      startTimer();
      schedule();
    } catch (err) {
      delete document.documentElement.dataset.starting;
      setStatus(isResume ? "paused" : "idle");
      log(`Start failed: ${err.message}`, "warn");
      showBanner("No sound yet. Check the volume and that the iPad isn't muted, then press Start.");
    }
  }

  /** Silence now and forget scheduled clicks; shared by stop and pause. */
  /** Add the time played since the last call to today's practice total. */
  function creditPractice() {
    if (!eng.creditFrom) return;
    const now = performance.now();
    const secs = (now - eng.creditFrom) / 1000;
    eng.creditFrom = now;
    if (secs > 0 && secs < 3600) settings.practiceDays = PROGRESS.addSeconds(settings.practiceDays, PROGRESS.dayKey(new Date()), secs);
  }
  function silence() {
    creditPractice();
    eng.creditFrom = 0;
    saveStore();
    stopTimer();
    for (const src of eng.sources) { try { src.stop(); } catch { /* already stopped */ } }
    eng.sources.clear();
    eng.visual = [];
    eng.polyVisual = [];
    eng.polyNext = null;
    if (typeof lightPoly === "function") lightPoly(-1);
    if (typeof setTrainerStatus === "function") setTrainerStatus("");
    eng.openHat = null;
    if (typeof clearGrooveStep === "function" && eng.grooveVisual) clearGrooveStep();
    eng.pending = null;
    eng.queued = null;
    eng.nowNote = null;
    if (eng.runStartPerf) {
      const ran = (performance.now() - eng.runStartPerf) / 1000;
      stats.runSeconds += ran;
      eng.elapsedBefore += ran;
    }
    eng.runStartPerf = 0;
    eng.soundingPattern = null;
    eng.inGap = false;
    $("gap-status").hidden = true;
    renderBeats();
  }

  function pause() {
    if (!isRunning()) return;
    if (rt.active && rt.current) rt.resumeStage = rt.current.stage;
    // Resume continues from the next bar number. A song form resumes from the start of the section it was in.
    if (eng.form) eng.form.resumeFrom = formSectionAt(eng.currentBar);
    else if (eng.currentBar !== null && eng.currentBar >= 0) eng.barOffset += eng.currentBar + 1;
    silence();
    setStatus("paused");
    log(`Pause at bar ${eng.barOffset}`);
    renderTempoNote();
  }

  /**
   * The system interrupted playback (call, other app, output change, background).
   * Apple HIG › Playing audio: pause, keep the place, never resume on our own.
   */
  function systemPause(message, cause) {
    if (!isRunning()) return;
    pause();
    stats.interruptions++;
    showBanner(message);
    log(`Paused by the system (${cause}): ${message}`, "warn");
  }

  function stop(reason, cause = "") {
    if ((eng.status === "idle" || eng.status === "interrupted") && !reason) return;
    silence();
    if (reason || !settings.keepReady) stopSilentTrack(); else armReadyTimer(); // stay ready for the next run
    micFinish();
    endTrainer();
    endForm();
    if (rt.active) endRoutine();
    if (reason) {
      stats.interruptions++;
      setStatus("interrupted");
      showBanner(reason);
      log(`Stopped by the system${cause ? ` (${cause})` : ""}: ${reason}`, "warn");
    } else {
      setStatus("idle");
      log("Stop");
    }
    renderTempoNote();
  }

  function setStatus(s) {
    eng.status = s;
    delete document.documentElement.dataset.starting;
    const pill = $("status-pill");
    pill.dataset.state = s;
    pill.textContent = { idle: "Ready", countIn: "Count-in", playing: "Running", paused: "Paused", interrupted: "Stopped" }[s];
    if (document.getElementById("cc-play")) renderCommandKeys();
    const running = s === "playing" || s === "countIn";
    // Primary: Start / Stop / Resume. Secondary: Pause while running, Stop while paused.
    const primary = $("start");
    primary.dataset.running = String(running);
    primary.textContent = running ? "Stop" : s === "paused" ? "Resume" : settings.workspace === "practice" ? "Start routine" : "Start";
    const locked = running || s === "paused";
    for (const id of ["ws-click", "ws-practice", "rail-click", "rail-practice"]) $(id).disabled = locked && !$(id).matches("[aria-pressed='true'], [aria-current='page']");
    renderPhoneTabs();
    const secondary = $("pause");
    secondary.hidden = !(running || s === "paused");
    secondary.textContent = s === "paused" ? "Stop" : "Pause";
    if (!running) { eng.currentUnit = -1; renderActiveBeat(); }
    if (s === "idle" || s === "interrupted") { $("pos-bar").textContent = "Bar –"; }
    renderLcd();
    updateAwake();
  }

  function startTimer() {
    stopTimer();
    try {
      if (!eng.worker) {
        const src = `let id=null;onmessage=(e)=>{clearInterval(id);id=null;if(e.data==="start"){id=setInterval(()=>postMessage(0),${TICK_MS});}};`;
        eng.worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
        eng.worker.onmessage = schedule;
      }
      eng.worker.postMessage("start");
    } catch (e) {
      log(`Worker timer unavailable (${e.message}); using page timer`, "warn");
      eng.fallbackTimer = setInterval(schedule, TICK_MS);
    }
  }
  function stopTimer() {
    if (eng.worker) eng.worker.postMessage("stop");
    if (eng.fallbackTimer) { clearInterval(eng.fallbackTimer); eng.fallbackTimer = null; }
  }

  function schedule() {
    if (!(eng.status === "playing" || eng.status === "countIn")) return;
    const ctx = eng.ctx;
    if (ctx.state !== "running") return; // statechange handler deals with it
    const perfNow = performance.now();
    const gap = perfNow - eng.lastTick;
    eng.lastTick = perfNow;
    if (document.hidden) stats.worstGapHidden = Math.max(stats.worstGapHidden, gap);
    else stats.worstGapVisible = Math.max(stats.worstGapVisible, gap);

    const now = ctx.currentTime;
    applyPending();

    let from = eng.scheduledUntil;
    const grace = eng.firstWindow ? 0.03 : 0;
    eng.firstWindow = false;
    if (from < now + MIN_LEAD - grace) {
      const missed = eng.plan.eventsIn(from, now + MIN_LEAD);
      if (missed.length) {
        stats.missed += missed.length;
        stats.missEvents++;
        log(`Missed ${missed.length} click${missed.length > 1 ? "s" : ""}: scheduler woke ${((now - from) * 1000).toFixed(0)} ms late${document.hidden ? " (page hidden)" : ""}`, "warn");
        // On screen: tell the player without stopping (Docs/UX.md › Messages, "Timing hiccup").
        // In the background the return-to-page rule handles it instead.
        if (!document.hidden && !eng.catchingUp) showHiccup(missed.length);
      }
      from = now + MIN_LEAD;
    }
    let to = now + LOOKAHEAD;
    if (to <= from) return;
    to = trainerAdvance(to); // tempo steps land on bar lines; a finished run ends on one
    if (to <= from) return;
    const sounds = kitBuffers(settings.sound);
    for (const e of eng.plan.eventsIn(from, to, { includeGaps: true })) {
      if (e.gap) {
        // Silent bar: nothing sounds; the beat lights still get the timing.
        e.pattern = eng.plan.segments[e.segment].pattern;
        eng.visual.push(e);
        continue;
      }
      const src = ctx.createBufferSource();
      src.buffer = pickTake(sounds, e.role === "countIn" ? "countIn" : e.level);
      src.connect(e.role !== "countIn" && e.level === L.sub ? eng.subGain : eng.bus.click.in);
      src.start(e.time);
      eng.sources.add(src);
      src.onended = () => eng.sources.delete(src);
      e.pattern = eng.plan.segments[e.segment].pattern;
      eng.visual.push(e);
      stats.scheduled++;
      stats.minHeadroom = Math.min(stats.minHeadroom, e.time - now);
    }
    if (grooveSounds()) scheduleGroove(from, to);
    schedulePoly(from, to);
    eng.scheduledUntil = to;
  }

  /**
   * Apply queued changes to the part of the plan not yet scheduled.
   * Pattern changes (meter, subdivision, accents) land on the next bar line.
   * Tempo changes land on the next beat or bar, per settings.tempoChange.
   */
  function applyPending() {
    if (!eng.pending) return;
    const { tempo, pattern } = eng.pending;
    if (tempo && eng.trainer) eng.trainer.bpm = tempo.bpm; // the trainer steps on from here
    const tempoUnit = settings.tempoChange === "now" ? "step" : settings.tempoChange;
    const apply = (unit) => {
      const pos = eng.plan.firstBoundaryAtOrAfter(eng.scheduledUntil, unit);
      if (!pos) return null;
      eng.plan = pattern
        ? eng.plan.changingAt(pos, (s) => ({ ...s, tempo: tempo || s.tempo, pattern: s.role === "music" ? pattern : s.pattern }))
        : eng.plan.changingTempoAt(tempo, pos);
      return { pos, unit };
    };
    let done = null;
    if (pattern) {
      // Accent-only changes keep the bar's grid, so they land on the next click;
      // a new meter or subdivision has to wait for the bar line.
      try { done = apply("step"); } catch { done = null; }
      if (!done) done = apply("bar");
    } else {
      done = apply(tempoUnit);
    }
    if (!done) return;
    eng.queued = { ...done.pos, label: eng.pending.label, unit: done.unit };
    eng.pending = null;
    log(`Change queued for bar ${done.pos.bar + 1}${done.pos.grid ? `, step ${done.pos.grid + 1}` : ""}: ${eng.queued.label}`);
    renderTempoNote();
  }

  /** kind: "tempo" or "pattern". A pattern change carries the tempo too (meter can change the beat unit). */
  function queueChange(kind) {
    if (!isRunning() || rt.active || eng.form) return;
    const prev = eng.pending || {};
    const pattern = kind === "pattern" ? currentPattern() : prev.pattern;
    const tempo = currentTempo();
    const parts = [`${fmtBpm(tempo.bpm)} BPM`];
    if (pattern) parts.push(pattern.meter.label + (pattern.subdivision > 1 ? ` ÷${pattern.subdivision}` : ""));
    eng.pending = { tempo, pattern, label: parts.join(", ") };
    renderTempoNote();
  }

  // ---------- system events ----------
  function onAudioState() {
    const st = eng.ctx.state;
    log(`Audio state: ${st}`, st === "running" ? "info" : "warn");
    if ((eng.status === "playing" || eng.status === "countIn") && st !== "running") {
      // Copy from Docs/UX.md › Messages.
      systemPause(document.hidden
        ? "Click paused while POCKET was in the background. Press Resume to continue."
        : "Click paused. A call or another app took over the sound. Press Resume when you're ready.", `audio ${st}`);
    }
  }

  document.addEventListener("visibilitychange", () => {
    const playing = eng.status === "playing" || eng.status === "countIn";
    if (document.hidden) {
      eng.hiddenAt = performance.now();
      eng.missedAtHide = stats.missed;
      log(`Page hidden${playing ? " while playing" : ""}`);
    } else {
      const away = eng.hiddenAt ? ((performance.now() - eng.hiddenAt) / 1000).toFixed(1) : "?";
      eng.hiddenAt = null;
      // Catch up first so clicks skipped while away are counted, then apply the
      // UX rule: if time was broken while away, stop and say so (Docs/UX.md).
      if (playing && eng.ctx && eng.ctx.state === "running") {
        eng.catchingUp = true;
        try { schedule(); } finally { eng.catchingUp = false; }
      }
      const missed = stats.missed - eng.missedAtHide;
      log(`Page visible after ${away} s; ${missed} clicks missed while away; audio ${eng.ctx ? eng.ctx.state : "not started"}`, missed ? "warn" : "info");
      if (playing && eng.ctx && eng.ctx.state !== "running") {
        systemPause("Click paused while POCKET was in the background. Press Resume to continue.", "audio stopped in background");
      } else if (playing && missed > 0) {
        systemPause(`Click paused: POCKET skipped ${missed} click${missed === 1 ? "" : "s"} while in the background. Press Resume to continue.`, "clicks skipped in background");
      }
    }
    updateAwake();
  });
  window.addEventListener("pagehide", (e) => log(`Page hide${e.persisted ? " (kept in memory)" : ""}`));
  window.addEventListener("pageshow", (e) => { if (e.persisted) log("Page restored from memory"); });
  document.addEventListener("freeze", () => log("Page frozen by the browser", "warn"));
  document.addEventListener("resume", () => log("Page resumed after freeze", "warn"));
  window.addEventListener("online", () => log("Network: online"));
  window.addEventListener("offline", () => log("Network: offline"));
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener("devicechange", () => {
      const playing = eng.status === "playing" || eng.status === "countIn";
      log(`Audio devices changed${playing ? " while playing" : ""}; output latency now ${ms(eng.ctx && eng.ctx.outputLatency)}`, "warn");
      if (playing && settings.routeStop) {
        systemPause("Click paused because the sound output changed. Check where it will play, then press Resume.", "output changed");
      }
    });
  }

  // ---------- keep the screen awake ----------
  // Wake Lock API first; if it's missing or refused, a silent looping inline
  // video (the NoSleep technique) keeps iPadOS from dimming and auto-locking.
  // Either way it only works while this page is in front: a web page cannot
  // unlock the iPad or stop the side button from locking it.
  const awakeState = { method: "off", video: null, wantTap: false, busy: false, again: false, lockRefused: false };
  function wantAwake() {
    // Paused counts as playing: you're mid-practice.
    const running = isRunning() || eng.status === "paused";
    return !document.hidden && (settings.awake === "always" || (settings.awake === "playing" && running));
  }
  // On iPad every browser is WebKit, and Chrome there can report a wake lock
  // that doesn't actually hold the screen (owner, 2026-11-26). So on WebKit both
  // methods run together, and a watchdog restarts whichever one drops.
  const AWAKE_BOTH = BROWSER.engine === "WebKit";
  async function updateAwake() {
    if (awakeState.busy) { awakeState.again = true; return; }
    awakeState.busy = true;
    awakeState.again = false;
    try {
      if (!wantAwake()) { releaseAwake(); return; }
      if ("wakeLock" in navigator && !eng.wakeLock && !awakeState.lockRefused) {
        try {
          const lock = await navigator.wakeLock.request("screen");
          eng.wakeLock = lock;
          lock.addEventListener("release", () => {
            if (eng.wakeLock === lock) eng.wakeLock = null;
            log("Screen wake lock released");
            refreshAwakeMethod();
            if (wantAwake()) setTimeout(updateAwake, 250);
          });
          log("Wake Lock granted", "info");
        } catch (e) {
          awakeState.lockRefused = true;
          log(`Wake Lock refused (${e.message})`, "warn");
        }
      }
      const needVideo = AWAKE_BOTH || !eng.wakeLock;
      const videoOn = awakeState.video && !awakeState.video.paused;
      if (needVideo && !videoOn) await startAwakeVideo();
      if (!needVideo && videoOn) awakeState.video.pause();
    } finally {
      awakeState.busy = false;
      refreshAwakeMethod();
      if (awakeState.again) updateAwake();
    }
  }
  function refreshAwakeMethod() {
    const lock = !!eng.wakeLock;
    const video = !!(awakeState.video && !awakeState.video.paused);
    let m = "off";
    if (lock && video) m = "both";
    else if (lock) m = "wakeLock";
    else if (video) m = "video";
    else if (wantAwake()) m = awakeState.wantTap ? "needsTap" : (("wakeLock" in navigator) || window.POCKET_NOSLEEP_MEDIA) ? "needsTap" : "unavailable";
    setAwakeMethod(m);
  }
  // Watchdog: every 5 s, put back anything the system took away.
  setInterval(() => {
    if (!wantAwake() || awakeState.busy) return;
    const videoDown = (AWAKE_BOTH || !eng.wakeLock) && awakeState.video && awakeState.video.paused && !awakeState.wantTap;
    const lockDown = "wakeLock" in navigator && !eng.wakeLock && !awakeState.lockRefused;
    if (videoDown || lockDown) {
      if (videoDown) log("Keep-awake video had stopped; restarting it", "warn");
      updateAwake();
    }
  }, 5000);
  async function startAwakeVideo() {
    const media = window.POCKET_NOSLEEP_MEDIA;
    if (!media) { setAwakeMethod("unavailable"); return; }
    if (!awakeState.video) {
      const v = document.createElement("video");
      v.setAttribute("playsinline", "");
      v.setAttribute("muted", "");
      v.setAttribute("title", "Keeps the screen awake");
      v.setAttribute("aria-hidden", "true");
      v.muted = true;
      v.className = "awake-video";
      for (const [type, src] of [["webm", media.webm], ["mp4", media.mp4]]) {
        const source = document.createElement("source");
        source.src = src;
        source.type = `video/${type}`;
        v.append(source);
      }
      // Loop by seeking: a plain loop attribute is unreliable for this on iOS.
      v.addEventListener("timeupdate", () => { if (v.currentTime > 0.5) v.currentTime = Math.random() * 0.4; });
      // If iPadOS pauses it, try again straight away (a tap may be needed).
      v.addEventListener("pause", () => { if (wantAwake() && !awakeState.busy) setTimeout(updateAwake, 300); });
      document.body.append(v);
      awakeState.video = v;
    }
    try {
      await awakeState.video.play();
      awakeState.wantTap = false;
      log("Keep-awake video playing", "info");
    } catch (e) {
      // Needs a tap first; the next tap anywhere retries.
      awakeState.wantTap = true;
    }
  }
  function releaseAwake() {
    if (eng.wakeLock) { const l = eng.wakeLock; eng.wakeLock = null; l.release().catch(() => {}); }
    if (awakeState.video && !awakeState.video.paused) awakeState.video.pause();
    awakeState.wantTap = false;
    setAwakeMethod("off");
  }
  function setAwakeMethod(m) { awakeState.method = m; renderAwake(); }
  function renderAwake() {
    const el = document.getElementById("awake-status");
    if (!el) return;
    const text = {
      both: "Screen is staying awake (Wake Lock + silent video).",
      wakeLock: "Screen is staying awake (Wake Lock).",
      video: "Screen is staying awake (silent video).",
      needsTap: "Tap anywhere to keep the screen awake.",
      unavailable: "This browser can't keep the screen awake.",
      off: settings.awake === "off" ? "Off: the iPad will dim and lock on its usual timer."
        : settings.awake === "playing" ? "Will keep the screen awake while the click is playing."
        : "Waiting to keep the screen awake.",
    }[awakeState.method];
    el.textContent = text;
    el.dataset.state = awakeState.method;
  }
  document.addEventListener("pointerdown", () => {
    if (!wantAwake()) return;
    const wantVideo = AWAKE_BOTH || !eng.wakeLock;
    const videoOn = awakeState.video && !awakeState.video.paused;
    if (awakeState.wantTap || (wantVideo && !videoOn) || (!eng.wakeLock && awakeState.lockRefused)) {
      awakeState.lockRefused = false;
      awakeState.wantTap = false;
      updateAwake();
    }
  }, true);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) awakeState.lockRefused = false; });

  // ---------- visual loop ----------
  function frame() {
    const running = eng.status === "playing" || eng.status === "countIn";
    if (running && eng.ctx) {
      const t = eng.ctx.currentTime - (eng.ctx.outputLatency || 0);
      if (rt.active) updatePractice(t);
      let latest = null;
      while (eng.visual.length && eng.visual[0].time <= t) latest = eng.visual.shift();
      if (latest && eng.queued && (latest.bar > eng.queued.bar || (latest.bar === eng.queued.bar && latest.grid >= eng.queued.grid))) {
        eng.nowNote = { text: `Now ${eng.queued.label}`, untilBar: latest.bar + 1 };
        eng.queued = null;
        renderTempoNote();
      }
      if (latest && latest.role === "music" && latest.pattern && patternKey(latest.pattern) !== patternKey(eng.soundingPattern)) {
        eng.soundingPattern = latest.pattern;
        renderBeats();
      }
      if (latest) {
        const inGap = !!latest.gap;
        if (inGap !== eng.inGap) {
          eng.inGap = inGap;
          $("gap-status").hidden = !inGap;
        }
      }
      if (latest && latest.sub === 0) {
        eng.currentUnit = latest.gap && settings.gapHideLights ? -1 : latest.unit;
        eng.currentRole = latest.role;
        eng.currentBar = latest.bar;
        if (latest.role === "music" && eng.status === "countIn") setStatus("playing");
        if (eng.nowNote && latest.bar >= eng.nowNote.untilBar) {
          eng.nowNote = null;
          renderTempoNote();
        }
        renderBeats();
        renderActiveBeat();
        renderLcd();
      }
      const elapsed = eng.elapsedBefore + (performance.now() - eng.runStartPerf) / 1000;
      $("pos-time").textContent = fmtClock(elapsed);
      if (settings.layout === "dense") {
        const barText = eng.currentBar === null ? "–" : eng.currentBar < 0 ? `C${eng.currentBar + eng.countInBars + 1}` : String(eng.currentBar + eng.barOffset + 1);
        if ($("cc-bar").textContent !== barText) $("cc-bar").textContent = barText;
        const beatText = eng.currentUnit >= 0 ? String(eng.currentUnit + 1) : "–";
        if ($("cc-beat").textContent !== beatText) $("cc-beat").textContent = beatText;
        const t = `${Math.floor(elapsed / 60)}:${String(Math.floor(elapsed % 60)).padStart(2, "0")}`;
        if ($("cc-length").textContent !== t) $("cc-length").textContent = t;
      }
      if (eng.creditFrom && performance.now() - eng.creditFrom > 15000) { creditPractice(); saveStore(); }
      if (mic.node) micFrame(eng.ctx.currentTime);
      if (eng.form && formFrame(t, latest)) { requestAnimationFrame(frame); return; }
      if (eng.trainer) trainerFrame(t);
      let crossNote = null;
      while (eng.polyVisual.length && eng.polyVisual[0].time <= t) crossNote = eng.polyVisual.shift();
      if (crossNote) lightPoly(crossNote.index);
      let step = null;
      while (eng.grooveVisual.length && eng.grooveVisual[0].time <= t) step = eng.grooveVisual.shift();
      if (step) showGrooveStep(step.step);
      if (rt.active && rt.current) $("pos-bar").textContent = `Stage ${rt.current.stage + 1}/${rt.stages.length}`;
      else $("pos-bar").textContent = eng.currentBar === null ? (eng.barOffset ? `Bar ${eng.barOffset + 1}` : "Bar –") : eng.currentBar < 0 ? `Count-in ${eng.currentBar + eng.countInBars + 1}` : `Bar ${eng.currentBar + eng.barOffset + 1}`;
    }
    if (mic.node && !running) micUiFrame();
    requestAnimationFrame(frame);
  }
  const fmtClock = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  // Audio clock vs system clock, sampled every 2 s while running.
  setInterval(() => {
    const running = eng.status === "playing" || eng.status === "countIn";
    if (!running || !eng.ctx || !eng.ctx.getOutputTimestamp || document.hidden) return;
    const ts = eng.ctx.getOutputTimestamp();
    if (!ts || !(ts.contextTime > 0) || !(ts.performanceTime > 0)) return;
    if (!eng.clockRef) { eng.clockRef = ts; return; }
    const dPerf = (ts.performanceTime - eng.clockRef.performanceTime) / 1000;
    if (dPerf < 10) return;
    const dCtx = ts.contextTime - eng.clockRef.contextTime;
    stats.driftPpm = ((dCtx - dPerf) / dPerf) * 1e6;
  }, 2000);

  // ---------- rendering ----------
  function renderTempo() {
    const tempo = currentTempo();
    $("bpm-display").textContent = fmtBpm(tempo.bpm);
    $("bpm-display").setAttribute("aria-label", `Tempo ${fmtBpm(tempo.bpm)} BPM. Tap to type a tempo.`);
    $("beat-glyph").textContent = glyphFor(tempo.beatUnit);
    renderDial(tempo.bpm);
    renderLcd();
  }
  function renderTempoNote(error) {
    const note = $("tempo-note");
    note.classList.toggle("error", !!error);
    if (error) { note.textContent = error; return; }
    const when = (unit) => ({ bar: "Next bar: ", beat: "Next beat: ", step: "Now ", now: "Now " })[unit] || "";
    const pendingUnit = (p) => (p.pattern ? (T.sameGrid(p.pattern, eng.soundingPattern) ? "step" : "bar") : settings.tempoChange);
    if (eng.pending) note.textContent = `${when(pendingUnit(eng.pending))}${eng.pending.label}`;
    else if (eng.queued) note.textContent = `${when(eng.queued.unit)}${eng.queued.label}`;
    else if (eng.nowNote) note.textContent = eng.nowNote.text;
    else note.textContent = "";
  }

  const patternKey = (p) => (p ? `${p.meter.label}|${p.meter.grouping}|${p.accents}|${p.subdivision}` : "");
  const describePattern = (p) => p.meter.label + (p.subdivision > 1 ? ` ÷${p.subdivision}` : "");

  /**
   * The main row shows what you hear. While playing, a pattern change you've
   * made but that hasn't reached its bar line yet shows as a preview row tagged
   * "Next bar"; taps then edit the preview (the pattern you'll hear next).
   */
  function renderBeats() {
    const target = currentPattern();
    const running = isRunning();
    // Accent edits show at once; a new meter or subdivision previews until its bar line.
    const waitsForBar = running && eng.soundingPattern && !T.sameGrid(eng.soundingPattern, target);
    const shown = waitsForBar ? eng.soundingPattern : target;
    const preview = waitsForBar ? target : null;
    drawBeatRow($("beats"), shown, !preview);
    $("beats-next").hidden = !preview;
    if (preview) {
      drawBeatRow($("beats-preview"), preview, true);
      $("next-tag").textContent = `Next bar · ${describePattern(preview)}`;
    }
  }
  function drawBeatRow(wrap, pattern, editable) {
    const meter = pattern.meter;
    const key = `${patternKey(pattern)}|${editable}`;
    if (wrap.dataset.key === key) return;
    wrap.dataset.key = key;
    wrap.textContent = "";
    meter.grouping.forEach((size, gi) => {
      const group = document.createElement("div");
      group.className = "beat-group";
      for (let j = 0; j < size; j++) {
        const unit = meter.groupStarts[gi] + j;
        const level = pattern.accents[unit];
        const b = document.createElement("button");
        b.type = "button";
        b.className = "beat";
        b.dataset.unit = String(unit);
        b.dataset.level = T.LEVEL_NAMES[level];
        b.disabled = !editable;
        b.setAttribute("aria-label", `Beat ${unit + 1}: ${describeLevel(level)}.${editable ? " Tap to change." : ""}`);
        group.append(b);
      }
      wrap.append(group);
    });
    if (wrap.id === "beats") renderActiveBeat();
  }
  function renderActiveBeat() {
    for (const b of $("beats").children) for (const dot of b.children) {
      const on = Number(dot.dataset.unit) === eng.currentUnit;
      dot.classList.toggle("on", on);
      if (on) dot.dataset.role = eng.currentRole || "music";
    }
  }
  const describeLevel = (l) => ({ [L.downbeat]: "strong accent", [L.group]: "group accent", [L.normal]: "normal", [L.muted]: "silent" })[l];

  /** Render a row of toggle chips into one or more containers (main screen and Settings). */
  function chip(containers, items, isOn, onPick) {
    for (const id of [].concat(containers)) renderChips($(id), items, isOn, onPick);
  }
  function renderChips(el, items, isOn, onPick) {
    el.textContent = "";
    for (const item of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.setAttribute("aria-pressed", String(isOn(item)));
      b.innerHTML = "";
      b.append(document.createTextNode(item.label));
      if (item.note) { const s = document.createElement("small"); s.textContent = item.note; b.append(s); }
      // Spoken name keeps label and note apart ("7/8, 2+2+3"), or uses a fuller name.
      if (item.spoken || item.note) b.setAttribute("aria-label", item.spoken || `${item.label}, ${item.note}`);
      b.addEventListener("click", () => { onPick(item); renderSetup(); saveStore(); });
      el.append(b);
    }
  }
  function renderSetup() {
    chip(["meter-chips", "meter-chips-sheet"], meterChoices(settings.meterId, true), (m) => m.id === settings.meterId, (m) => {
      if (m.id === CUSTOM_CHIP_ID) { openMeterEditor(); return; }
      if (formActive()) { formLockedToast(); return; }
      if (m.id === settings.meterId) return;
      settings.meterId = m.id;
      settings.accents = null;
      renderTempo(); queueChange("pattern"); renderBeats();
    });
    const subNames = { 1: "off", 2: "÷2", 3: "÷3", 4: "÷4", 5: "÷5", 6: "÷6", 7: "÷7" };
    chip(["sub-chips", "sub-chips-sheet", "me-sub-chips"], SUBDIVISIONS.map((n) => ({ id: n, label: n === 1 ? "Off" : subNames[n], spoken: n === 1 ? "No subdivision" : `Subdivide by ${n}` })), (s) => s.id === settings.subdivision, (s) => {
      if (formActive()) { formLockedToast(); return; }
      settings.subdivision = s.id; queueChange("pattern"); renderBeats();
    });
    const pickSwing = (x) => {
      if (x.id === settings.swing) return;
      settings.swing = x.id;
      log(`Swing: ${x.id === 50 ? "straight" : `${x.id}%`}`);
      queueChange("pattern");
    };
    chip(["swing-chips", "swing-chips-sheet"], SWING_CHOICES, (x) => x.id === settings.swing, pickSwing);
    renderMeterEditor();
    renderPoly();
    renderTrainer();
    renderForm();
    renderTiming();
    const applies = swingApplies();
    $("swing-field").hidden = !applies;
    $("swing-note-sheet").textContent = applies
      ? "Moves the second note of each pair later; beats stay exact. 67% is triplet swing."
      : "Swing works with ÷2 (eighths) and ÷4 (sixteenths), or with a groove playing. Pick one under Subdivision.";
    for (const b of $("swing-chips-sheet").querySelectorAll("button")) b.disabled = !applies;
    chip("countin-chips", COUNT_IN_MODES, (c) => c.id === settings.countInMode, (c) => { settings.countInMode = c.id; });
    chip("countin-bars-chips", COUNT_IN_BARS.map((n) => ({ id: n, label: `${n} bar${n > 1 ? "s" : ""}` })), (c) => c.id === settings.countInBars, (c) => { settings.countInBars = c.id; });
    $("countin-bars").hidden = settings.countInMode === "off";
    chip("tempo-change-chips", TEMPO_CHANGE, (t) => t.id === settings.tempoChange, (t) => { settings.tempoChange = t.id; log(`Tempo changes land on: ${t.label}`); });
    renderLcd();
    renderPracticeChips();
    chip("layout-chips", [{ id: "dense", label: "Dense", note: "command centre" }, { id: "clean", label: "Clean" }], (l) => l.id === settings.layout, (l) => {
      if (l.id === settings.layout) return;
      settings.layout = l.id;
      applyLayout();
      log(`Layout: ${l.label}`);
    });
    if (document.getElementById("cc-play")) renderCommandKeys();
    renderGroove();
    chip("concept-chips", CONCEPTS, (c) => c.id === settings.concept, (c) => {
      if (c.id === settings.concept) return;
      settings.concept = c.id;
      applyConcept();
      log(`Design concept: ${c.label} (${c.name})`);
    });
    const pickSound = (s) => {
      settings.sound = s.id;
      log(`Sound: ${s.label}${s.recorded ? " (recorded)" : ""}`);
      if (!isRunning()) previewSound();
    };
    chip("sound-chips", SAMPLE_KITS, (s) => s.id === settings.sound, pickSound);
    chip("synth-chips", SYNTH_KITS, (s) => s.id === settings.sound, pickSound);
    chip("user-sound-chips", userKits, (s) => s.id === settings.sound, pickSound);
    renderUserSoundActions();
    chip("accent-style-chips", SND.ACCENT_STYLES, (a) => a.id === settings.accentStyle, (a) => {
      if (a.id === settings.accentStyle) return;
      settings.accentStyle = a.id;
      rebuildBuffers();
      if (!isRunning()) previewSound();
    });
    chip("countin-sound-chips", SND.COUNT_IN_SOUNDS, (c) => c.id === settings.countInSound, (c) => {
      if (c.id === settings.countInSound) return;
      settings.countInSound = c.id;
      rebuildBuffers();
      if (!isRunning()) previewSound();
    });
    chip("awake-chips", [{ id: "off", label: "Off" }, { id: "playing", label: "While playing" }, { id: "always", label: "Always" }],
      (a) => a.id === settings.awake, (a) => {
        if (a.id === settings.awake) return;
        settings.awake = a.id;
        log(`Keep screen awake: ${a.label}`);
        renderAwake();
        updateAwake();
      });
  }

  function envInfo() {
    const ctx = eng.ctx;
    const standalone = (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
    return {
      "Browser": BROWSER.label,
      "Version": IS_PWA ? "Home-screen build" : "Preview",
      "Design concept": CONCEPTS.find((c) => c.id === settings.concept).label,
      "Opened from": standalone ? "Home Screen" : "Browser",
      "Offline copy": offlineStatus,
      "Sample rate": ctx ? `${ctx.sampleRate} Hz` : "starts with audio",
      "Base latency": ctx ? ms(ctx.baseLatency) : "–",
      "Output latency": ctx ? ms(ctx.outputLatency) : "–",
      "Audio session": navigator.audioSession ? navigator.audioSession.type : "not supported",
      "Plays in silent mode": silentModeStatus(),
      "Screen wake lock": "wakeLock" in navigator ? "supported" : "not supported",
      "Keeping screen awake": { both: "yes (Wake Lock + video)", wakeLock: "yes (Wake Lock)", video: "yes (silent video)", needsTap: "needs a tap", unavailable: "not possible", off: "no" }[awakeState.method],
    };
  }
  function renderMetrics() {
    const running = eng.status === "playing" || eng.status === "countIn";
    const runSeconds = stats.runSeconds + (running && eng.runStartPerf ? (performance.now() - eng.runStartPerf) / 1000 : 0);
    const rows = [
      ["Play time", fmtClock(runSeconds), ""],
      ["Clicks scheduled", String(stats.scheduled), ""],
      ["Missed clicks", String(stats.missed), stats.missed ? "bad" : stats.scheduled ? "good" : ""],
      ["Worst timer gap", stats.worstGapVisible ? `${stats.worstGapVisible.toFixed(0)} ms` : "–", stats.worstGapVisible > LOOKAHEAD * 1000 ? "bad" : ""],
      ["Worst gap, hidden", stats.worstGapHidden ? `${stats.worstGapHidden.toFixed(0)} ms` : "–", stats.worstGapHidden > LOOKAHEAD * 1000 ? "bad" : ""],
      ["Last start: tap to click", stats.lastStartMs == null ? "–" : `${stats.lastStartMs.toFixed(0)} ms (+ touch ≈ 8–16)`, ""],
      ["Tightest lead", Number.isFinite(stats.minHeadroom) ? `${(stats.minHeadroom * 1000).toFixed(1)} ms` : "–", ""],
      ["Audio vs system clock", stats.driftPpm === null ? "needs 10 s" : `${stats.driftPpm >= 0 ? "+" : ""}${stats.driftPpm.toFixed(1)} ppm`, ""],
      ["Interruptions", String(stats.interruptions), stats.interruptions ? "bad" : ""],
      ...Object.entries(envInfo()).map(([k, v]) => [k, v, ""]),
    ];
    const dl = $("metrics");
    if (dl.children.length !== rows.length) {
      dl.textContent = "";
      for (const [k] of rows) {
        const div = document.createElement("div");
        div.className = "metric";
        const dt = document.createElement("dt"); dt.textContent = k;
        const dd = document.createElement("dd");
        div.append(dt, dd);
        dl.append(div);
      }
    }
    rows.forEach(([, v, cls], i) => {
      const dd = dl.children[i].querySelector("dd");
      if (dd.textContent !== v) dd.textContent = v;
      dd.className = cls;
    });
  }

  function renderChecks() {
    const wrap = $("checks");
    wrap.textContent = "";
    for (const c of CHECKS) {
      const box = document.createElement("div");
      box.className = "check";
      const h = document.createElement("h3"); h.textContent = c.title;
      const p = document.createElement("p"); p.textContent = c.text;
      const rows = document.createElement("div"); rows.className = "check-rows";
      for (const r of c.rows) {
        const row = document.createElement("div"); row.className = "check-row";
        const id = `check-${r.id}`;
        const label = document.createElement("label"); label.htmlFor = id; label.textContent = r.label;
        const sel = document.createElement("select"); sel.id = id;
        for (const o of r.options) { const opt = document.createElement("option"); opt.textContent = o; sel.append(opt); }
        sel.value = answers[r.id] || r.options[0];
        sel.addEventListener("change", () => { answers[r.id] = sel.value; log(`Result recorded: ${r.label} → ${sel.value}`); saveStore(); });
        row.append(label, sel);
        rows.append(row);
      }
      box.append(h, p, rows);
      wrap.append(box);
    }
  }

  function buildReport() {
    const lines = ["POCKET web test report", `Generated: ${new Date().toString()}`, `Browser: ${BROWSER.label}`, `User agent: ${navigator.userAgent}`, ""];
    lines.push("Environment");
    for (const [k, v] of Object.entries(envInfo())) lines.push(`  ${k}: ${v}`);
    lines.push("", "Counters");
    const runSeconds = stats.runSeconds + (eng.runStartPerf ? (performance.now() - eng.runStartPerf) / 1000 : 0);
    lines.push(`  Play time: ${fmtClock(runSeconds)} (${stats.starts} starts)`);
    lines.push(`  Clicks scheduled: ${stats.scheduled}`);
    lines.push(`  Missed clicks: ${stats.missed} in ${stats.missEvents} incidents`);
    lines.push(`  Worst timer gap visible / hidden: ${stats.worstGapVisible.toFixed(0)} / ${stats.worstGapHidden.toFixed(0)} ms (lookahead ${LOOKAHEAD * 1000} ms)`);
    lines.push(`  Tightest lead: ${Number.isFinite(stats.minHeadroom) ? (stats.minHeadroom * 1000).toFixed(1) + " ms" : "n/a"}`);
    lines.push(`  Audio vs system clock: ${stats.driftPpm === null ? "n/a" : stats.driftPpm.toFixed(1) + " ppm"}`);
    lines.push(`  Interruptions: ${stats.interruptions}`);
    lines.push(`  Settings: ${fmtBpm(settings.bpm)} BPM, ${currentMeter().label}, subdivision ${settings.subdivision}${swingApplies() && settings.swing > 50 ? ` swing ${settings.swing}%` : ""}, count-in ${settings.countInMode} (${settings.countInBars} bar), tempo changes on next ${settings.tempoChange}, sound ${settings.sound} (accents: ${settings.accentStyle}, count-in: ${settings.countInSound}, subdivisions ${settings.subVolume}%), volume ${settings.volume}%, gap click ${settings.gapMode === "off" ? "off" : gapSummary()}${settings.gapMode !== "off" ? ` (lights ${settings.gapHideLights ? "hidden" : "shown"})` : ""}, keep screen awake ${settings.awake}, stop on output change ${settings.routeStop}, play in silent mode ${settings.playOnSilent}`);
    lines.push("", "Checklist");
    for (const c of CHECKS) for (const r of c.rows) lines.push(`  ${r.label}: ${answers[r.id] || "Not tried"}`);
    lines.push("", "Practice sessions (latest first)");
    if (!sessions.length) lines.push("  (none saved)");
    for (const x of sessions.slice(0, 5)) {
      lines.push(`  ${x.date.slice(0, 16).replace("T", " ")}: ${x.start}→${x.top} by ${x.step}, ${x.play}s/${x.rest}s, clean ${x.cleanTempo ?? "–"} BPM, ${x.stages.filter((r) => r.completed).length}/${x.stages.length} stages done${x.notes ? `, notes: ${x.notes}` : ""}`);
    }
    lines.push("", "Notes", `  ${$("notes").value.trim() || "(none)"}`, "", "Event log (oldest first)");
    for (const e of logEntries) lines.push(`  ${e.at.slice(11, 19)} [${e.status}] ${e.message}`);
    return lines.join("\n");
  }

  // ---------- controls ----------
  function setBpm(v) {
    if (formActive()) { showToast("The song's sections set the tempo. Edit the sections to change it."); renderTempo(); return; }
    const next = clampBpm(v);
    if (next === settings.bpm) { renderTempo(); return; }
    settings.bpm = next;
    if (eng.trainer) eng.trainer.base = next; // a tempo you set by hand is the new start
    renderTempo();
    renderTempoNote();
    queueChange("tempo");
    saveStore();
  }

  $("pause").addEventListener("click", () => (isRunning() ? pause() : eng.status === "paused" ? stop() : null));
  $("banner-dismiss").addEventListener("click", () => { hideBanner(); if (eng.status === "interrupted") setStatus("idle"); });
  // Hardware keyboard tempo (HIG › Steppers: a modifier for bigger steps): ↑/↓ ±1, Shift ±5.
  document.addEventListener("keydown", (e) => {
    if (keypad.open || e.target.closest("input, textarea, select, [role=slider]")) return;
    if (!$("settings").hidden) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      if (!tempoLocked()) setBpm(Math.round(settings.bpm) + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 5 : 1));
    }
  });
  // Nudges. ±1 repeats while held: after 400 ms, 8 steps a second, no
  // acceleration; stops when the finger lifts or slides off (Docs/UX.md J3).
  const HOLD_DELAY = 400;
  const HOLD_RATE = 125;
  /** Tempo lock (Command Center switch): stops accidental tempo changes. */
  function tempoLocked() {
    if (!settings.tempoLock) return false;
    showToast("Tempo is locked. Turn off Tempo lock to change it.");
    return true;
  }
  const nudge = (b) => { if (!tempoLocked()) setBpm(Math.round(settings.bpm) + Number(b.dataset.nudge)); };
  let hold = null;
  function endHold() {
    if (!hold) return;
    clearTimeout(hold.timer);
    clearInterval(hold.repeat);
    hold = null;
  }
  document.querySelectorAll("[data-nudge]").forEach((b) => {
    const repeats = Math.abs(Number(b.dataset.nudge)) === 1;
    b.addEventListener("click", (e) => {
      // Pointer presses already stepped on pointerdown; this handles keyboard and ±5.
      if (repeats && e.detail !== 0) return;
      nudge(b);
    });
    if (!repeats) return;
    b.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      endHold();
      // Touch captures the pointer implicitly; release it so sliding off ends the hold.
      if (b.hasPointerCapture && b.hasPointerCapture(e.pointerId)) b.releasePointerCapture(e.pointerId);
      nudge(b);
      hold = { timer: setTimeout(() => { if (hold) hold.repeat = setInterval(() => nudge(b), HOLD_RATE); }, HOLD_DELAY) };
    });
    for (const type of ["pointerup", "pointercancel", "pointerleave", "lostpointercapture"]) b.addEventListener(type, endHold);
    b.addEventListener("contextmenu", (e) => e.preventDefault());
  });
  window.addEventListener("blur", endHold);

  const taps = [];
  $("tap").addEventListener("click", () => {
    if (tempoLocked()) return;
    const now = performance.now();
    if (taps.length && now - taps[taps.length - 1] > 2000) taps.length = 0;
    taps.push(now);
    if (taps.length > 5) taps.shift();
    if (taps.length >= 2) {
      const avg = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
      setBpm(Math.round(60000 / avg));
    } else {
      const note = $("tempo-note");
      note.classList.remove("error");
      note.textContent = "Tap again";
    }
  });

  // ---------- number pad ----------
  // iPadOS shows its full keyboard even for number fields, so POCKET draws its
  // own pad (HIG › Pickers: shown in context, next to the value being edited).
  // Used for the tempo and the Practice setup values. The first key replaces
  // the shown value. Hardware keys work too (digits, ".", Backspace, Enter, Escape).
  const keypad = { open: false, text: "", fresh: true, lastFocus: null, cfg: null };
  function placeKeypad() {
    const el = $("keypad");
    const anchor = keypad.cfg.anchor.getBoundingClientRect();
    const transportTop = document.querySelector(".transport").getBoundingClientRect().top;
    const w = el.offsetWidth, h = el.offsetHeight;
    const left = Math.min(Math.max(16, anchor.left), window.innerWidth - w - 16);
    let top = anchor.bottom + 8;
    if (top + h > transportTop - 8) top = Math.max(16, transportTop - 8 - h);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }
  const fmtNum = (v, decimals) => (decimals ? fmtBpm(v) : String(Math.round(v)));
  function renderKeypad(error) {
    const cfg = keypad.cfg;
    const v = $("keypad-value");
    v.textContent = keypad.fresh ? fmtNum(cfg.value, cfg.decimals) : (keypad.text || "–");
    v.classList.toggle("fresh", keypad.fresh);
    const note = $("keypad-note");
    note.textContent = error || `${cfg.min} to ${cfg.max}${cfg.unit ? ` ${cfg.unit}` : ""}`;
    note.classList.toggle("error", !!error);
  }
  /** cfg: { title, value, min, max, decimals (0 or 2), unit, anchor, onSet(value) } */
  function openKeypad(cfg) {
    if (keypad.open) closeKeypad();
    keypad.cfg = cfg;
    keypad.open = true;
    keypad.text = "";
    keypad.fresh = true;
    keypad.lastFocus = document.activeElement;
    $("keypad-title").textContent = cfg.title;
    $("keypad").querySelector('[data-key="."]').disabled = !cfg.decimals;
    $("keypad").hidden = false;
    renderKeypad();
    placeKeypad();
    $("keypad").querySelector('[data-key="1"]').focus({ preventScroll: true });
  }
  function closeKeypad() {
    if (!keypad.open) return;
    keypad.open = false;
    $("keypad").hidden = true;
    if (keypad.lastFocus && document.contains(keypad.lastFocus)) keypad.lastFocus.focus({ preventScroll: true });
  }
  function pressKey(k) {
    const cfg = keypad.cfg;
    let t = keypad.fresh ? "" : keypad.text;
    if (k === "back") t = t.slice(0, -1);
    else if (k === ".") { if (cfg.decimals && !t.includes(".")) t = (t || "0") + "."; }
    else if (t.includes(".")) { if (t.split(".")[1].length < cfg.decimals) t += k; }
    else if (t.length < 3) t += k; // every POCKET value fits in three whole digits
    keypad.text = t;
    keypad.fresh = false;
    renderKeypad();
  }
  function commitKeypad() {
    const cfg = keypad.cfg;
    if (keypad.fresh) { closeKeypad(); return; }
    const v = Number(keypad.text);
    if (!keypad.text || !Number.isFinite(v) || v < cfg.min || v > cfg.max) {
      renderKeypad(`Enter a value from ${cfg.min} to ${cfg.max}.`);
      return;
    }
    closeKeypad();
    cfg.onSet(v);
  }
  $("bpm-display").addEventListener("click", () => {
    if (tempoLocked()) return;
    if (keypad.open && keypad.cfg.anchor === $("bpm-display")) { closeKeypad(); return; }
    openKeypad({ title: "Set tempo", value: settings.bpm, min: T.TEMPO_MIN, max: T.TEMPO_MAX, decimals: 2, unit: "BPM", anchor: $("bpm-display"), onSet: setBpm });
  });
  $("keypad").addEventListener("click", (e) => { const b = e.target.closest("[data-key]"); if (b && !b.disabled) pressKey(b.dataset.key); });
  $("keypad-set").addEventListener("click", commitKeypad);
  $("keypad-cancel").addEventListener("click", closeKeypad);
  document.addEventListener("pointerdown", (e) => {
    if (keypad.open && !e.target.closest("#keypad, .transport") && !keypad.cfg.anchor.contains(e.target)) closeKeypad();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (!keypad.open) return;
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); pressKey(e.key); }
    else if (e.key === "." || e.key === ",") { e.preventDefault(); pressKey("."); }
    else if (e.key === "Backspace") { e.preventDefault(); pressKey("back"); }
    else if (e.key === "Enter") { e.preventDefault(); commitKeypad(); }
    else if (e.key === "Escape") { e.preventDefault(); closeKeypad(); }
  });
  window.addEventListener("resize", () => { if (keypad.open) placeKeypad(); });

  function onBeatTap(e) {
    const dot = e.target.closest(".beat");
    if (!dot || dot.disabled) return;
    if (eng.form) return; // a song form plays its own accents
    const meter = currentMeter();
    const accents = currentAccents(meter).slice();
    const unit = Number(dot.dataset.unit);
    accents[unit] = CYCLE[(CYCLE.indexOf(accents[unit]) + 1) % CYCLE.length];
    settings.accents = accents;
    queueChange("pattern");
    renderBeats();
    renderActiveBeat();
    saveStore();
  }
  $("beats").addEventListener("click", onBeatTap);
  $("beats-preview").addEventListener("click", onBeatTap);

  $("volume").value = String(settings.volume);
  $("volume-out").textContent = `${settings.volume}%`;
  $("volume").addEventListener("input", (e) => {
    settings.volume = Number(e.target.value);
    $("volume-out").textContent = `${settings.volume}%`;
    if (eng.master) eng.master.gain.setTargetAtTime(volumeGain(settings.volume), eng.ctx.currentTime, 0.015);
    saveStore();
  });
  $("opt-silent").checked = settings.playOnSilent;
  $("opt-silent").addEventListener("change", (e) => {
    settings.playOnSilent = e.target.checked;
    log(`Play in silent mode: ${settings.playOnSilent ? "on" : "off"} (applies from the next Start)`);
    setAudioSession();
    if (!settings.playOnSilent) stopSilentTrack();
    saveStore();
  });
  $("opt-route").checked = settings.routeStop;
  $("opt-route").addEventListener("change", (e) => { settings.routeStop = e.target.checked; saveStore(); });
  $("notes").value = stored.notes || "";
  $("notes").addEventListener("input", saveStore);

  $("copy-report").addEventListener("click", () => {
    const text = buildReport();
    const fallback = () => {
      const ta = $("report-fallback");
      ta.value = text;
      ta.hidden = false;
      ta.focus();
      ta.select();
      $("copy-report").textContent = "Select all and copy";
    };
    try {
      navigator.clipboard.writeText(text).then(() => {
        $("copy-report").textContent = "Copied";
        setTimeout(() => ($("copy-report").textContent = "Copy report"), 2000);
      }, fallback);
    } catch { fallback(); }
  });
  $("reset-stats").addEventListener("click", () => {
    Object.assign(stats, freshStats());
    if (eng.runStartPerf) eng.runStartPerf = performance.now();
    log("Counters reset");
  });

  document.addEventListener("keydown", (e) => {
    if (e.code === "Space" && !e.target.closest("input, textarea, select, button")) {
      e.preventDefault();
      $("start").click();
    }
  });

  // ---------- offline (home-screen build only) ----------
  let offlineStatus = IS_PWA ? "checking…" : "needs home-screen build";
  if (IS_PWA && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then((reg) => {
      const done = () => { offlineStatus = "ready"; log("Offline copy saved on this device", "info"); };
      if (reg.active) offlineStatus = "ready";
      else {
        const w = reg.installing || reg.waiting;
        if (w) w.addEventListener("statechange", () => { if (w.state === "activated") done(); });
      }
    }).catch((e) => { offlineStatus = "failed"; log(`Offline copy failed: ${e.message}`, "warn"); });
  } else if (IS_PWA) {
    offlineStatus = "not supported";
  }

  // ---------- practice: interval ladder (M2) ----------
  // The whole ladder is one immutable plan: count-in, play stage 1, then for each
  // later stage a silent rest that ends in a 1-bar count-in at the next tempo, then
  // play. Stages are rounded to whole bars so every stage starts on a downbeat.
  // Repeat / Step down rebuild the plan from the next rest; earlier clicks never move.
  const rt = { active: false, stages: [], meta: [], playIdx: [], log: [], current: null, resumeStage: 0, summaryOpen: false, startedAt: null, rateStage: null, discardArmed: false };

  function clampCfg() {
    const n = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
    routineCfg.start = n(Math.round(routineCfg.start), T.TEMPO_MIN, T.TEMPO_MAX, 130);
    routineCfg.step = n(Math.round(routineCfg.step), 1, 20, 5);
    routineCfg.top = n(Math.round(routineCfg.top), routineCfg.start, T.TEMPO_MAX, Math.max(routineCfg.start, 160));
    routineCfg.play = n(Math.round(routineCfg.play), 5, 600, 30);
    routineCfg.rest = n(Math.round(routineCfg.rest), 0, 300, 15);
    routineCfg.subdivision = [1, 2, 3, 4, 5, 6, 7].includes(routineCfg.subdivision) ? routineCfg.subdivision : 2;
    routineCfg.kind = routineCfg.kind === "subdivisions" ? "subdivisions" : "ladder";
    if (!Array.isArray(routineCfg.subs) || !routineCfg.subs.length) routineCfg.subs = [routineCfg.subdivision];
    routineCfg.subs = [...new Set(routineCfg.subs.filter((n) => n >= 1 && n <= 7))].sort((a, b) => a - b);
    if (!findMeter(routineCfg.meterId)) routineCfg.meterId = "4/4";
    if (!ROUTINE_GAPS.some((g) => g.id === routineCfg.gaps)) routineCfg.gaps = "off";
  }
  /** Stages as { bpm, sub } for the working routine. */
  function stagesFor(cfg = routineCfg) {
    if (cfg.kind === "subdivisions") return cfg.subs.map((sub) => ({ bpm: cfg.start, sub }));
    return ladder(cfg.start).map((bpm) => ({ bpm, sub: cfg.subdivision }));
  }
  const stageLabel = (st) => `${fmtBpm(st.bpm)} BPM${routineCfg.kind === "subdivisions" || st.sub > 1 ? ` ÷${st.sub}` : ""}`;
  function routineMeter() {
    const d = findMeter(routineCfg.meterId) || METERS[0];
    return T.makeMeter(d.num, d.den, d.grouping);
  }
  function routineGaps() {
    const g = routineCfg.gaps;
    if (g === "bars31") return { mode: "cycle", play: 3, mute: 1 };
    if (g === "bars22") return { mode: "cycle", play: 2, mute: 2 };
    if (typeof g === "string" && g.startsWith("random")) return { mode: "random", percent: Number(g.slice(6)), seed: settings.gapSeed };
    return { mode: "off" };
  }
  function ladder(from) {
    const out = [];
    for (let t = from; t <= routineCfg.top + 1e-9 && out.length < 60; t += routineCfg.step) out.push(t);
    return out.length ? out : [from];
  }
  function routinePattern(sub = routineCfg.subdivision) {
    const meter = routineMeter();
    const accents = Array.isArray(routineCfg.accents) && routineCfg.accents.length === meter.num ? routineCfg.accents : T.defaultAccents(meter);
    return T.makePattern({ meter, subdivision: sub, accents });
  }
  const routineTempo = (bpm) => T.makeTempo(bpm, routineMeter().defaultBeatUnit);
  function stageBars(seconds, tempo, pattern) {
    const barSec = tempo.secondsPerWhole * pattern.meter.num / pattern.meter.den;
    return { bars: Math.max(1, Math.round(seconds / barSec)), barSec };
  }
  function segmentsForStage(stages, i, withRest) {
    const pattern = routinePattern(stages[i].sub);
    const meter = pattern.meter;
    const tempo = routineTempo(stages[i].bpm);
    const countIn = T.makePattern({ meter, subdivision: 1, accents: pattern.accents.map((l) => (l === T.LEVEL.muted ? T.LEVEL.normal : l)) });
    const items = [];
    if (withRest) {
      const { bars } = stageBars(routineCfg.rest, tempo, pattern);
      if (bars > 1) {
        const silent = T.makePattern({ meter, accents: Array(meter.num).fill(T.LEVEL.muted), subLevel: T.LEVEL.muted });
        items.push({ seg: T.makeSegment({ pattern: silent, tempo, bars: bars - 1 }), meta: { stage: i, phase: "rest" } });
      }
    }
    items.push({ seg: T.makeSegment({ pattern: countIn, tempo, bars: 1, role: "countIn" }), meta: { stage: i, phase: "countIn" } });
    items.push({ seg: T.makeSegment({ pattern, tempo, bars: stageBars(routineCfg.play, tempo, pattern).bars }), meta: { stage: i, phase: "play" } });
    return items;
  }
  function indexPlays() {
    rt.playIdx = [];
    rt.meta.forEach((m, i) => { if (m.phase === "play") rt.playIdx[m.stage] = i; });
  }
  function buildRoutinePlan(from, startTime) {
    const items = segmentsForStage(rt.stages, from, false);
    for (let i = from + 1; i < rt.stages.length; i++) items.push(...segmentsForStage(rt.stages, i, true));
    eng.plan = new T.PlaybackPlan(items.map((x) => x.seg), startTime, { gaps: routineGaps() });
    rt.meta = items.map((x) => x.meta);
    rt.current = null;
    indexPlays();
  }
  function beginRoutine() {
    clampCfg();
    rt.stages = stagesFor();
    rt.log = rt.stages.map((st) => ({ tempo: st.bpm, sub: st.sub, label: stageLabel(st), started: false, completed: false, effort: null, clean: false }));
    rt.resumeStage = 0;
    rt.active = true;
    rt.summaryOpen = false;
    rt.rateStage = null;
    rt.finished = false;
    rt.startedAt = new Date().toISOString();
    log(`Routine "${routineCfg.name}": ${rt.stages.map(stageLabel).join(" → ")}, ${routineCfg.play} s play, ${routineCfg.rest} s rest`);
    renderPractice();
  }

  function updatePractice(t) {
    const plan = eng.plan;
    let idx = 0;
    for (let i = 0; i < plan.segmentCount; i++) {
      const span = plan.segmentSpan(i);
      if (t >= span.start) idx = i;
    }
    const end = plan.endTime;
    if (end !== null && t >= end) {
      if (rt.current && rt.current.phase === "play") rt.log[rt.current.stage].completed = true;
      rt.finished = true;
      log("Routine complete", "info");
      stop();
      return;
    }
    const meta = rt.meta[idx];
    if (!rt.current || rt.current.idx !== idx) {
      const prev = rt.current;
      if (prev && prev.phase === "play" && prev.stage !== meta.stage) {
        rt.log[prev.stage].completed = true;
        rt.rateStage = prev.stage;
      }
      if (meta.phase === "play") rt.log[meta.stage].started = true;
      rt.current = { ...meta, idx };
      renderPracticeLive();
    }
    const playSpan = plan.segmentSpan(rt.playIdx[meta.stage]);
    const left = meta.phase === "play" ? playSpan.end - t : playSpan.start - t;
    const secs = Math.max(0, Math.ceil(left));
    const text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    if ($("rt-time").textContent !== text) $("rt-time").textContent = text;
  }

  function renderPracticeLive() {
    const cur = rt.current;
    if (!cur) return;
    const stage = cur.stage;
    $("rt-phase").dataset.phase = cur.phase;
    $("rt-phase").textContent = { play: "Play", rest: "Rest", countIn: "Count-in" }[cur.phase];
    const st = rt.stages[stage];
    $("rt-tempo").textContent = fmtBpm(st.bpm);
    $("rt-sub").textContent = routineCfg.kind === "subdivisions" || st.sub > 1 ? `÷${st.sub} · ${subdivisionName(routinePattern(st.sub))}` : "";
    const next = rt.stages[stage + 1];
    $("rt-stage").textContent = `${routineCfg.name} · Stage ${stage + 1} of ${rt.stages.length}${cur.phase === "play" ? (next !== undefined ? ` · Next: ${stageLabel(next)}` : " · Last stage") : ` · Coming up: ${stageLabel(st)}`}`;
    const canChange = cur.phase === "play";
    $("rt-repeat").disabled = !canChange;
    $("rt-down").disabled = !canChange;
    renderRating();
  }
  function renderRating() {
    const show = rt.rateStage !== null && rt.current && rt.current.phase !== "play";
    $("rt-rate").hidden = !show;
    if (!show) return;
    const entry = rt.log[rt.rateStage];
    $("rt-rate-q").textContent = `How did ${entry.label} feel?`;
    $("rt-clean").checked = entry.clean;
    renderPracticeChips();
  }
  function renderPracticeChips() {
    const changed = () => { clampCfg(); renderPreview(); renderRoutines(); };
    chip("rt-sub-chips", [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: n, label: n === 1 ? "Off" : `÷${n}` })), (x) => x.id === routineCfg.subdivision, (x) => { routineCfg.subdivision = x.id; routineCfg.subs = [x.id]; changed(); });
    // Subdivision routines: tap to add or remove; played in order from slow to fast.
    chip("rt-subs-chips", [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: n, label: `÷${n}` })), (x) => routineCfg.subs.includes(x.id), (x) => {
      const has = routineCfg.subs.includes(x.id);
      if (has && routineCfg.subs.length === 1) return;
      routineCfg.subs = has ? routineCfg.subs.filter((n) => n !== x.id) : routineCfg.subs.concat([x.id]);
      changed();
    });
    chip("rt-meter-chips", meterChoices(routineCfg.meterId), (m) => m.id === routineCfg.meterId, (m) => {
      if (m.id === routineCfg.meterId) return;
      routineCfg.meterId = m.id;
      routineCfg.accents = null; // a different meter starts from its default accents
      changed();
    });
    chip("rt-gap-chips", ROUTINE_GAPS, (g) => g.id === routineCfg.gaps, (g) => { routineCfg.gaps = g.id; changed(); });
    if (rt.rateStage !== null && rt.log[rt.rateStage]) {
      const entry = rt.log[rt.rateStage];
      chip("rt-effort", [1, 2, 3, 4, 5].map((n) => ({ id: n, label: String(n), note: n === 1 ? "easy" : n === 5 ? "hard" : "" })), (x) => x.id === entry.effort, (x) => { entry.effort = x.id; log(`Effort ${x.id} for ${entry.label}`); });
    }
  }

  /** Repeat the current stage, or step down, from the next rest on. */
  function changeLadder(kind) {
    const cur = rt.current;
    if (!rt.active || !cur || cur.phase !== "play") return;
    const plan = eng.plan;
    const nextIdx = rt.meta.findIndex((m) => m.stage === cur.stage + 1);
    const boundary = nextIdx >= 0 ? plan.segmentSpan(nextIdx).start : plan.endTime;
    if (boundary <= eng.scheduledUntil + 0.01) { $("rt-note").textContent = "Too late for this stage. Try again during the next one."; return; }
    const keep = rt.stages.slice(0, cur.stage + 1);
    const here = rt.stages[cur.stage];
    const lower = Math.max(T.TEMPO_MIN, here.bpm - routineCfg.step);
    let stages;
    if (kind === "repeat") stages = keep.concat([{ ...here }], rt.stages.slice(cur.stage + 1));
    else if (routineCfg.kind === "subdivisions") {
      // One step slower, then the remaining subdivisions at that tempo.
      stages = keep.concat([{ bpm: lower, sub: here.sub }], rt.stages.slice(cur.stage + 1).map((st) => ({ bpm: lower, sub: st.sub })));
    } else stages = keep.concat(ladder(lower).map((bpm) => ({ bpm, sub: here.sub })));
    const cut = nextIdx >= 0 ? nextIdx : plan.segmentCount;
    const tail = [];
    for (let i = cur.stage + 1; i < stages.length; i++) tail.push(...segmentsForStage(stages, i, true));
    eng.plan = new T.PlaybackPlan(plan.segments.slice(0, cut).concat(tail.map((x) => x.seg)), plan.startTime, { gaps: plan.gaps });
    rt.meta = rt.meta.slice(0, cut).concat(tail.map((x) => x.meta));
    rt.stages = stages;
    rt.log = rt.log.slice(0, cur.stage + 1).concat(stages.slice(cur.stage + 1).map((st) => ({ tempo: st.bpm, sub: st.sub, label: stageLabel(st), started: false, completed: false, effort: null, clean: false })));
    indexPlays();
    const msg = kind === "repeat" ? `Repeating ${stageLabel(here)} next` : routineCfg.kind === "subdivisions" ? `Next: ${stageLabel(stages[cur.stage + 1])}, the rest at that tempo` : `Next stage: ${stageLabel(stages[cur.stage + 1])}, then up again`;
    $("rt-note").textContent = msg;
    log(`Routine changed (${kind === "repeat" ? "repeat" : "step down"}): ${stages.slice(cur.stage + 1).map(stageLabel).join(" → ")}`);
    renderPracticeLive();
  }

  function endRoutine() {
    rt.active = false;
    rt.summaryOpen = rt.log.some((x) => x.started);
    rt.current = null;
    rt.discardArmed = false;
    $("rt-note").textContent = "";
    renderPractice();
    if (rt.summaryOpen) renderSummary();
  }
  function renderSummary() {
    const rows = $("rt-rows");
    rows.textContent = "";
    rt.log.forEach((entry, i) => {
      if (!entry.started) return;
      const tr = document.createElement("tr");
      const td = (content) => { const c = document.createElement("td"); if (content instanceof Node) c.append(content); else c.textContent = content; tr.append(c); };
      td(String(i + 1));
      td(entry.label || `${fmtBpm(entry.tempo)} BPM`);
      td(entry.completed ? "Yes" : "Stopped");
      const sel = document.createElement("select");
      sel.setAttribute("aria-label", `Effort for stage ${i + 1}`);
      for (const v of ["–", "1", "2", "3", "4", "5"]) { const o = document.createElement("option"); o.textContent = v; sel.append(o); }
      sel.value = entry.effort ? String(entry.effort) : "–";
      sel.addEventListener("change", () => { entry.effort = sel.value === "–" ? null : Number(sel.value); });
      td(sel);
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = entry.clean;
      cb.setAttribute("aria-label", `Stage ${i + 1} was clean`);
      cb.addEventListener("change", () => { entry.clean = cb.checked; fillCleanTempo(); });
      td(cb);
      rows.append(tr);
    });
    const done = rt.log.filter((x) => x.completed).length;
    $("rt-sum-title").textContent = `${routineCfg.name}: ${rt.finished ? `complete · ${done} stages` : `stopped · ${done} stage${done === 1 ? "" : "s"} completed`}`;
    $("rt-notes").value = "";
    fillCleanTempo();
  }
  function fillCleanTempo() {
    const sel = $("rt-clean-tempo");
    const tempos = [...new Set(rt.log.filter((x) => x.started).map((x) => x.tempo))].sort((a, b) => b - a);
    const clean = rt.log.filter((x) => x.clean).map((x) => x.tempo);
    const done = rt.log.filter((x) => x.completed).map((x) => x.tempo);
    const best = clean.length ? Math.max(...clean) : done.length ? Math.max(...done) : tempos[tempos.length - 1];
    sel.textContent = "";
    for (const t of tempos) { const o = document.createElement("option"); o.value = String(t); o.textContent = `${fmtBpm(t)} BPM`; sel.append(o); }
    if (best !== undefined) sel.value = String(best);
  }
  function renderPractice() {
    $("practice-setup").hidden = rt.active || rt.summaryOpen;
    $("practice-live").hidden = !rt.active;
    $("practice-summary").hidden = !rt.summaryOpen;
    if (!rt.active && !rt.summaryOpen) {
      renderRoutines();
      renderRtFields();
      renderPracticeChips();
      renderPreview();
    }
    renderHistory();
  }
  function renderPreview() {
    clampCfg();
    const stages = stagesFor();
    let total = 0;
    stages.forEach((st, i) => {
      const pattern = routinePattern(st.sub);
      const tempo = routineTempo(st.bpm);
      const play = stageBars(routineCfg.play, tempo, pattern);
      total += play.bars * play.barSec;
      const rest = stageBars(routineCfg.rest, tempo, pattern);
      total += i === 0 ? play.barSec : rest.bars * rest.barSec;
    });
    const m = Math.floor(total / 60), sec = Math.round(total % 60);
    const gap = ROUTINE_GAPS.find((g) => g.id === routineCfg.gaps);
    $("rt-preview").textContent = `${stages.length} stage${stages.length === 1 ? "" : "s"}: ${stages.map(stageLabel).join(" → ")} · about ${m} min ${String(sec).padStart(2, "0")} s${routineCfg.gaps !== "off" ? ` · gap click ${gap.label.toLowerCase()}` : ""}`;
  }
  function renderHistory() {
    const list = $("rt-history");
    list.textContent = "";
    if (!sessions.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "Sessions you save appear here.";
      list.append(li);
      return;
    }
    for (const x of sessions.slice(0, 10)) {
      const li = document.createElement("li");
      const when = new Date(x.date);
      const head = document.createElement("div");
      head.textContent = `${when.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} · clean ${x.cleanTempo ?? "–"} BPM`;
      const meta = document.createElement("div");
      meta.className = "meta";
      const efforts = x.stages.map((r) => r.effort).filter(Boolean);
      const avg = efforts.length ? (efforts.reduce((a, b) => a + b, 0) / efforts.length).toFixed(1) : null;
      const range = x.kind === "subdivisions" ? `${x.start} BPM ÷${(x.subs || []).join(" ÷")}` : `${x.start}→${x.top} by ${x.step}`;
      meta.textContent = `${x.routine ? `${x.routine} · ` : ""}${range} · ${x.stages.filter((r) => r.completed).length}/${x.stages.length} stages${avg ? ` · effort ${avg}` : ""}${x.notes ? ` · ${x.notes}` : ""}`;
      li.append(head, meta);
      list.append(li);
    }
  }

  const RT_FIELDS = {
    start: { title: "Start tempo", min: T.TEMPO_MIN, max: T.TEMPO_MAX, unit: "BPM" },
    step: { title: "Step up by", min: 1, max: 20, unit: "BPM" },
    top: { title: "Top tempo", min: T.TEMPO_MIN, max: T.TEMPO_MAX, unit: "BPM" },
    play: { title: "Play", min: 5, max: 600, unit: "seconds" },
    rest: { title: "Rest", min: 0, max: 300, unit: "seconds" },
  };
  function renderRtFields() {
    const subsKind = routineCfg.kind === "subdivisions";
    $("practice-setup").dataset.kind = routineCfg.kind;
    $("rt-start-label").textContent = subsKind ? "Tempo" : "Start tempo";
    $("rt-step-label").textContent = subsKind ? "Step down by" : "Step up by";
    for (const [k, f] of Object.entries(RT_FIELDS)) {
      const b = $(`rt-${k}`);
      b.textContent = String(routineCfg[k]);
      b.setAttribute("aria-label", `${k === "start" && subsKind ? "Tempo" : f.title}: ${routineCfg[k]} ${f.unit}. Tap to change.`);
    }
  }
  for (const [k, f] of Object.entries(RT_FIELDS)) {
    $(`rt-${k}`).addEventListener("click", (e) => {
      openKeypad({
        ...f, value: routineCfg[k], decimals: 0, anchor: e.currentTarget,
        onSet: (v) => { routineCfg[k] = v; clampCfg(); renderRtFields(); renderPreview(); renderRoutines(); saveStore(); },
      });
    });
  }
  $("rt-repeat").addEventListener("click", () => changeLadder("repeat"));
  $("rt-down").addEventListener("click", () => changeLadder("down"));
  $("rt-clean").addEventListener("change", (e) => { if (rt.rateStage !== null) rt.log[rt.rateStage].clean = e.target.checked; });
  $("rt-save").addEventListener("click", () => {
    const session = {
      date: rt.startedAt || new Date().toISOString(),
      routine: routineCfg.name, kind: routineCfg.kind,
      start: routineCfg.start, step: routineCfg.step, top: routineCfg.top, play: routineCfg.play, rest: routineCfg.rest,
      meter: routineMeter().label, subdivision: routineCfg.subdivision, subs: routineCfg.subs.slice(), gaps: routineCfg.gaps,
      stages: rt.log.filter((x) => x.started).map(({ tempo, sub, completed, effort, clean }) => ({ tempo, sub, completed, effort, clean })),
      cleanTempo: Number($("rt-clean-tempo").value) || null,
      notes: $("rt-notes").value.trim(),
    };
    sessions.unshift(session);
    sessions.length = Math.min(sessions.length, 200);
    rt.summaryOpen = false;
    rt.finished = false;
    saveStore();
    log(`Session saved: clean ${session.cleanTempo} BPM`, "info");
    showToast("Session saved");
    renderPractice();
  });
  $("rt-discard").addEventListener("click", () => {
    if (!rt.discardArmed) { rt.discardArmed = true; $("rt-discard").textContent = "Tap again to discard"; return; }
    rt.discardArmed = false;
    $("rt-discard").textContent = "Discard";
    rt.summaryOpen = false;
    rt.finished = false;
    log("Session discarded");
    renderPractice();
  });

  // ---------- routine library ----------
  const ROUTINE_KEYS = ["kind", "start", "step", "top", "play", "rest", "subdivision", "subs", "meterId", "accents", "gaps"];
  const routineUI = { armedDelete: false, naming: null };
  const savedRoutine = () => routines.find((r) => r.id === routineId) || null;
  const routineEdited = () => { const r = savedRoutine(); return !r || ROUTINE_KEYS.some((k) => JSON.stringify(r[k] ?? null) !== JSON.stringify(routineCfg[k] ?? null)); };
  function routineSummary(r) {
    const gap = ROUTINE_GAPS.find((g) => g.id === r.gaps);
    const what = r.kind === "subdivisions" ? `${r.start} BPM · ${r.subs.map((n) => `÷${n}`).join(" ")}` : `${r.start}→${r.top} by ${r.step}${r.subdivision > 1 ? ` · ÷${r.subdivision}` : ""}`;
    return `${what} · ${r.play} s / ${r.rest} s${r.meterId !== "4/4" ? ` · ${r.meterId}` : ""}${r.gaps && r.gaps !== "off" ? ` · gaps ${gap ? gap.label.toLowerCase() : ""}` : ""}`;
  }
  function selectRoutine(r) {
    routineId = r.id;
    for (const k of Object.keys(routineCfg)) delete routineCfg[k];
    Object.assign(routineCfg, JSON.parse(JSON.stringify(r)));
    clampCfg();
    routineUI.armedDelete = false;
    log(`Routine selected: ${r.name}`);
    saveStore();
    renderPractice();
  }
  function renderRoutines() {
    const list = $("rt-routines");
    list.textContent = "";
    for (const r of routines) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "preset-load";
      b.setAttribute("aria-current", String(r.id === routineId));
      const name = document.createElement("span"); name.className = "name"; name.textContent = r.name;
      const sum = document.createElement("span"); sum.className = "sum"; sum.textContent = routineSummary(r.id === routineId ? routineCfg : r);
      b.append(name, sum);
      if (r.note) { const n = document.createElement("span"); n.className = "sum"; n.textContent = r.note; b.append(n); }
      b.addEventListener("click", () => { if (r.id !== routineId) selectRoutine(r); });
      li.append(b);
      list.append(li);
    }
    const edited = routineEdited();
    const cur = savedRoutine();
    $("rt-edited").hidden = !edited || !cur;
    $("rt-update").disabled = !cur || !edited;
    $("rt-update").textContent = "Update";
    $("rt-update").setAttribute("aria-label", cur ? `Update “${cur.name}” with these settings` : "Update routine");
    $("rt-delete").disabled = !cur;
    $("rt-delete").textContent = routineUI.armedDelete ? "Tap again to delete" : "Delete";
    $("rt-rename").disabled = !cur;
  }
  function openRoutineName(mode) {
    routineUI.naming = mode;
    $("rt-name-form").hidden = false;
    $("rt-library-actions").hidden = true;
    $("rt-name-input").value = mode === "rename" ? routineCfg.name : `${routineCfg.name} (mine)`;
    $("rt-name-confirm").textContent = mode === "rename" ? "Rename" : "Save";
    $("rt-name-input").focus();
    $("rt-name-input").select();
  }
  function closeRoutineName() {
    $("rt-name-form").hidden = true;
    $("rt-library-actions").hidden = false;
    routineUI.naming = null;
  }
  $("rt-name-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("rt-name-input").value.trim();
    if (!name) { $("rt-name-input").focus(); return; }
    if (routineUI.naming === "rename") {
      const r = savedRoutine();
      if (r) { r.name = name; routineCfg.name = name; log(`Routine renamed: ${name}`); }
    } else {
      const r = { ...JSON.parse(JSON.stringify(routineCfg)), id: `r-${Date.now().toString(36)}`, name, note: "" };
      routines.push(r);
      routineId = r.id;
      Object.assign(routineCfg, { id: r.id, name, note: "" });
      log(`Routine saved: ${name}`, "info");
      showToast(`Saved “${name}”`);
    }
    closeRoutineName();
    saveStore();
    renderPractice();
  });
  $("rt-name-cancel").addEventListener("click", closeRoutineName);
  $("rt-save-new").addEventListener("click", () => openRoutineName("new"));
  $("rt-rename").addEventListener("click", () => openRoutineName("rename"));
  $("rt-update").addEventListener("click", () => {
    const r = savedRoutine();
    if (!r) return;
    for (const k of ROUTINE_KEYS) r[k] = JSON.parse(JSON.stringify(routineCfg[k] ?? null));
    log(`Routine updated: ${r.name}`, "info");
    showToast(`Updated “${r.name}”`);
    saveStore();
    renderRoutines();
  });
  $("rt-delete").addEventListener("click", () => {
    const r = savedRoutine();
    if (!r) return;
    if (!routineUI.armedDelete) { routineUI.armedDelete = true; renderRoutines(); return; }
    routines.splice(routines.indexOf(r), 1);
    log(`Routine deleted: ${r.name}`);
    routineUI.armedDelete = false;
    if (routines.length) selectRoutine(routines[0]);
    else { routineId = null; saveStore(); renderPractice(); }
  });

  function setWorkspace(name) {
    if (isRunning() || eng.status === "paused") return;
    settings.workspace = name;
    document.documentElement.dataset.workspace = name;
    $("ws-click").setAttribute("aria-pressed", String(name === "click"));
    $("ws-practice").setAttribute("aria-pressed", String(name === "practice"));
    if (name === "click") { $("rail-click").setAttribute("aria-current", "page"); $("rail-practice").removeAttribute("aria-current"); }
    else { $("rail-practice").setAttribute("aria-current", "page"); $("rail-click").removeAttribute("aria-current"); }
    setStatus(eng.status);
    renderPractice();
    renderPoly(); // the cross-rhythm dots belong to the Click workspace
    saveStore();
  }

  // iPhone layout (D-044): a tab bar replaces the long scroll. Click, Songs and
  // Groove are views of the Click workspace; Practice is the Practice workspace.
  // While something plays or is paused, the other workspace's tab is locked,
  // like the workspace switch.
  function renderPhoneTabs() {
    const ws = settings.workspace;
    const active = ws === "practice" ? "practice" : settings.phoneTab;
    document.documentElement.dataset.phoneTab = active;
    const locked = isRunning() || eng.status === "paused";
    for (const b of document.querySelectorAll("#phone-tabs button")) {
      const tab = b.dataset.tab;
      if (tab === active) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
      b.disabled = locked && (tab === "practice") !== (ws === "practice");
    }
  }
  for (const b of document.querySelectorAll("#phone-tabs button")) {
    b.addEventListener("click", () => {
      const tab = b.dataset.tab;
      if (tab === "practice") { setWorkspace("practice"); }
      else {
        if (settings.workspace !== "click") setWorkspace("click");
        if (settings.workspace !== "click") return;
        settings.phoneTab = tab;
        saveStore();
      }
      renderPhoneTabs();
      window.scrollTo({ top: 0 });
    });
  }
  $("ws-click").addEventListener("click", () => setWorkspace("click"));
  $("ws-practice").addEventListener("click", () => setWorkspace("practice"));
  $("rail-click").addEventListener("click", () => setWorkspace("click"));
  $("rail-practice").addEventListener("click", () => setWorkspace("practice"));

  // ---------- console readout (concept D) ----------
  const NOTE_NAMES = { 1: "Whole", 2: "Half", 4: "Quarter", 8: "Eighth", 16: "Sixteenth", 32: "Thirty-second" };
  function subdivisionName(pattern) {
    const den = pattern.meter.den;
    const unit = NOTE_NAMES[den] || `1/${den}`;
    const sub = pattern.subdivision;
    if (sub === 1) return unit;
    const finer = { 2: NOTE_NAMES[den * 2], 4: NOTE_NAMES[den * 4], 8: NOTE_NAMES[den * 8] }[sub];
    const tuplet = { 3: "Triplet", 5: "Quintuplet", 6: "Sextuplet", 7: "Septuplet" }[sub];
    return `${unit} + ${finer || tuplet || `÷${sub}`}`;
  }
  function renderLcd() {
    const pattern = eng.form && eng.soundingPattern ? eng.soundingPattern : currentPattern(); // the section being played
    const meter = pattern.meter;
    const grouping = meter.grouping.some((g) => g > 1) && !meter.compound ? ` (${meter.grouping.join("+")})` : "";
    $("lcd-meter").textContent = `${meter.num}/${meter.den}${grouping} time`;
    const countIn = settings.countInMode === "off" ? "No count-in" : `Count-in ${settings.countInBars} bar${settings.countInBars > 1 ? "s" : ""}`;
    const swing = pattern.swingOffset ? ` · swing ${pattern.swing}%` : "";
    $("lcd-pattern").textContent = `${subdivisionName(pattern)}${swing} · ${(allSounds().find((k) => k.id === settings.sound) || SOUNDS[0]).label} · ${countIn}`;
    const bar = eng.currentBar === null ? null : eng.currentBar + eng.barOffset + 1;
    $("lcd-state").textContent = {
      idle: "Ready at bar 1",
      countIn: "Count-in",
      playing: bar ? `Playing · bar ${bar}` : "Playing",
      paused: eng.form && eng.form.sections[eng.form.resumeFrom] ? `Paused · resumes in ${eng.form.sections[eng.form.resumeFrom].name}` : `Paused · resumes at bar ${eng.barOffset + 1}`,
      interrupted: "Stopped by the system",
    }[eng.status];
    $("status-meta").textContent = `${eng.ctx ? eng.ctx.sampleRate / 1000 + " kHz" : "Audio off"} · Web Audio clock · settings saved on this device`;
  }

  // ---------- gap click ----------
  function currentGaps() {
    if (settings.gapMode === "cycle") return { mode: "cycle", play: settings.gapPlay, mute: settings.gapMute };
    if (settings.gapMode === "random") return { mode: "random", percent: settings.gapPercent, seed: settings.gapSeed };
    return { mode: "off" };
  }
  function gapSummary() {
    if (settings.gapMode === "cycle") return `Play ${settings.gapPlay} bar${settings.gapPlay > 1 ? "s" : ""}, then ${settings.gapMute} silent`;
    if (settings.gapMode === "random") return `About ${settings.gapPercent}% of bars silent · pattern #${settings.gapSeed}`;
    return "Every bar sounds";
  }
  /** Apply new gap settings now: same timing, so nothing already heard moves. */
  function gapsChanged() {
    if ((isRunning() || eng.status === "paused") && eng.plan) eng.plan = eng.plan.withGaps(currentGaps());
    log(`Gap click: ${gapSummary()}`);
    renderGap();
    saveStore();
  }
  function renderGap() {
    const modes = [{ id: "off", label: "Off" }, { id: "cycle", label: "Bars" }, { id: "random", label: "Random" }];
    const pick = (m) => { if (m.id === settings.gapMode) return; settings.gapMode = m.id; gapsChanged(); };
    renderChips($("gap-chips"), modes, (m) => m.id === settings.gapMode, (m) => { pick(m); });
    renderChips($("gap-chips-sheet"), modes, (m) => m.id === settings.gapMode, (m) => { pick(m); });
    $("gap-summary").textContent = gapSummary();
    $("gap-cycle").hidden = settings.gapMode !== "cycle";
    $("gap-random").hidden = settings.gapMode !== "random";
    $("gap-play").textContent = String(settings.gapPlay);
    $("gap-mute").textContent = String(settings.gapMute);
    $("gap-seed").textContent = `#${settings.gapSeed}`;
    renderChips($("gap-percent-chips"), [10, 20, 30, 40, 50].map((n) => ({ id: n, label: `${n}%` })), (x) => x.id === settings.gapPercent, (x) => { settings.gapPercent = x.id; gapsChanged(); });
    $("gap-hide").checked = settings.gapHideLights;
  }
  for (const [id, key, title] of [["gap-play", "gapPlay", "Bars that play"], ["gap-mute", "gapMute", "Silent bars"]]) {
    $(id).addEventListener("click", (e) => openKeypad({
      title, value: settings[key], min: 1, max: 16, decimals: 0, unit: "bars", anchor: e.currentTarget,
      onSet: (v) => { settings[key] = v; gapsChanged(); },
    }));
  }
  $("gap-reseed").addEventListener("click", () => { settings.gapSeed = Math.floor(1000 + Math.random() * 9000); gapsChanged(); });
  $("gap-hide").addEventListener("change", (e) => { settings.gapHideLights = e.target.checked; renderGap(); saveStore(); });

  // ---------- presets ----------
  const presetUI = { editing: false, armedDelete: null, renaming: null, lastFocus: null, anchor: null };
  const snapshot = () => Object.fromEntries(PRESET_FIELDS.map((k) => [k, settings[k] === undefined || settings[k] === null ? null : JSON.parse(JSON.stringify(settings[k]))]));
  // Presets saved before a field existed get its default (gaps off); the random
  // pattern number only matters when the preset has one.
  const PRESET_DEFAULTS = { gapMode: "off", gapPlay: 2, gapMute: 2, gapPercent: 30, swing: 50, grooveOn: false, polyOn: false, polyNotes: 3, polyBeats: 4, polySound: "agogo", trainerOn: false, trainerEvery: 4, trainerAmount: 4, trainerUp: true, trainerTarget: 160, trainerEnd: "hold", formOn: false, formSections: [] };
  // A song saved before a mixer channel existed fills in that channel's default.
  const presetValue = (p, k) => (k === "mix" && p.mix ? cleanMix(p.mix) : p[k] !== undefined ? p[k] : PRESET_DEFAULTS[k]);
  const samePreset = (p) => PRESET_FIELDS.every((k) => presetValue(p, k) === undefined || JSON.stringify(presetValue(p, k) ?? null) === JSON.stringify(settings[k] ?? null));
  const currentPreset = () => presets.find((p) => p.id === settings.presetId) || null;
  function presetSummary(p) {
    const m = findMeter(p.meterId);
    const kit = allSounds().find((k) => k.id === p.sound);
    const gm = presetValue(p, "gapMode");
    const gaps = gm === "cycle" ? ` · gaps ${presetValue(p, "gapPlay")}/${presetValue(p, "gapMute")}` : gm === "random" ? ` · gaps ${presetValue(p, "gapPercent")}%` : "";
    const sw = presetValue(p, "swing");
    const swing = sw > 50 && T.SWING_SUBDIVISIONS.includes(p.subdivision) ? ` swing ${sw}%` : "";
    return `${fmtBpm(p.bpm)} · ${m ? (m.label || m.id) + (m.note ? ` ${m.note}` : "") : p.meterId}${p.subdivision > 1 ? ` ÷${p.subdivision}` : ""}${swing} · ${kit ? kit.label : isUserSoundId(p.sound) ? "Wood block" : p.sound}${gaps}`;
  }
  function renderPresetCurrent() {
    const p = currentPreset();
    $("preset-name").textContent = p ? p.name : "Not saved";
    $("preset-edited").hidden = !p || samePreset(p);
  }
  // ---------- command centre ----------
  function renderCommandKeys() {
    const running = isRunning();
    const play = $("cc-play");
    play.dataset.state = running ? "running" : eng.status === "paused" ? "paused" : "idle";
    $("cc-play-label").textContent = running ? "Pause" : eng.status === "paused" ? "Resume" : "Play";
    play.querySelector("span[aria-hidden]").textContent = running ? "❚❚" : "▶";
    $("cc-stop").disabled = !(running || eng.status === "paused");
    const i = presets.findIndex((p) => p.id === settings.presetId);
    $("cc-prev").disabled = presets.length < 2 || i <= 0;
    $("cc-next").disabled = presets.length < 2 || i >= presets.length - 1;
    $("cc-countin").setAttribute("aria-pressed", String(settings.countInMode !== "off"));
    $("cc-gap").setAttribute("aria-pressed", String(settings.gapMode !== "off"));
    const meter = currentMeter();
    $("cc-beat1").setAttribute("aria-pressed", String(currentAccents(meter)[0] === L.downbeat));
    $("cc-lock").setAttribute("aria-pressed", String(settings.tempoLock));
    const p = currentPattern();
    $("cc-config").textContent = `${subdivisionName(p)}${p.swingOffset ? ` · swing ${p.swing}%` : ""}${settings.gapMode !== "off" ? " · gaps" : ""}`;
  }
  function songMeta(p) {
    const m = findMeter(p.meterId);
    const sections = p.formOn && Array.isArray(p.formSections) ? p.formSections.length : 0;
    return `${m ? (m.label || m.id) + (m.custom && m.note ? ` ${m.note}` : "") : p.meterId}${sections ? ` · ${sections} ${sections === 1 ? "section" : "sections"}` : ""}`;
  }
  function renderSetlist() {
    const list = $("cc-songs");
    list.textContent = "";
    presets.forEach((p, i) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cc-song";
      b.setAttribute("aria-current", String(p.id === settings.presetId));
      const kit = allSounds().find((k) => k.id === presetValue(p, "sound"));
      b.innerHTML = "";
      for (const [cls, text] of [["no", String(i + 1).padStart(2, "0")], ["name", p.name], ["bpm-col", `${fmtBpm(p.bpm)} BPM`], ["meta", songMeta(p)]]) {
        const span = document.createElement("span"); span.className = cls; span.textContent = text; b.append(span);
      }
      b.setAttribute("aria-label", `${i + 1}. ${p.name}, ${fmtBpm(p.bpm)} BPM, ${songMeta(p)}${kit ? `, ${kit.label}` : ""}`);
      b.addEventListener("click", () => { if (p.id !== settings.presetId) loadPreset(p); });
      li.append(b);
      list.append(li);
    });
    $("cc-setlist-count").textContent = presets.length ? `· ${presets.length}` : "";
    const i = presets.findIndex((p) => p.id === settings.presetId);
    const next = i >= 0 ? presets[i + 1] : presets[0];
    const after = i >= 0 ? presets[i + 2] : presets[1];
    $("cc-next-name").textContent = next ? next.name : "–";
    $("cc-next-sub").textContent = next ? `${fmtBpm(next.bpm)} BPM · ${songMeta(next)}` : "End of list";
    $("cc-after-name").textContent = after ? after.name : "–";
    $("cc-after-sub").textContent = after ? `${fmtBpm(after.bpm)} BPM · ${songMeta(after)}` : "";
    const notes = $("cc-notes");
    const cur = currentPreset();
    notes.disabled = !cur;
    if (document.activeElement !== notes) notes.value = cur ? presetNotes[cur.id] || "" : "";
    $("cc-notes-state").textContent = cur ? `${cur.name} · saved automatically` : "Save the setup as a song to keep notes";
    renderCommandKeys();
    if (chart.tab === "chart") showChart();
  }
  let notesTimer = null;
  $("cc-notes").addEventListener("input", (e) => {
    const cur = currentPreset();
    if (!cur) return;
    presetNotes[cur.id] = e.target.value;
    clearTimeout(notesTimer);
    notesTimer = setTimeout(saveStore, 400);
  });
  function stepSong(dir) {
    const i = presets.findIndex((p) => p.id === settings.presetId);
    const target = presets[i < 0 ? 0 : i + dir];
    if (target) loadPreset(target);
  }
  $("cc-stop").addEventListener("click", () => stop());
  $("cc-prev").addEventListener("click", () => stepSong(-1));
  $("cc-next").addEventListener("click", () => stepSong(1));
  $("cc-countin").addEventListener("click", () => {
    settings.countInMode = settings.countInMode === "off" ? "every" : "off";
    log(`Count-in: ${settings.countInMode === "off" ? "off" : "every start"}`);
    renderSetup(); renderCommandKeys(); saveStore();
  });
  $("cc-gap").addEventListener("click", () => {
    settings.gapMode = settings.gapMode === "off" ? (settings.lastGapMode || "cycle") : "off";
    if (settings.gapMode !== "off") settings.lastGapMode = settings.gapMode;
    gapsChanged(); renderCommandKeys();
  });
  $("cc-beat1").addEventListener("click", () => {
    const meter = currentMeter();
    const accents = currentAccents(meter).slice();
    accents[0] = accents[0] === L.downbeat ? (meter.grouping[0] > 1 ? L.group : L.normal) : L.downbeat;
    settings.accents = accents;
    queueChange("pattern"); renderBeats(); renderActiveBeat(); renderCommandKeys(); saveStore();
  });
  $("cc-lock").addEventListener("click", () => {
    settings.tempoLock = !settings.tempoLock;
    log(`Tempo lock: ${settings.tempoLock ? "on" : "off"}`);
    renderCommandKeys(); saveStore();
  });
  // Panic restart: stop everything, then start again cleanly from the count-in.
  $("cc-panic").addEventListener("click", async () => {
    log("Panic restart", "warn");
    if (isRunning() || eng.status === "paused" || eng.status === "interrupted") stop();
    hideBanner();
    await start();
  });
  $("cc-add").addEventListener("click", () => { openPresets($("cc-manage")); openPresetName("new"); });
  $("cc-manage").addEventListener("click", (e) => ($("presets").hidden ? openPresets(e.currentTarget) : closePresets()));

  function applyLayout() {
    document.documentElement.dataset.layout = settings.layout;
  }

  function renderPresets() {
    if (document.getElementById("cc-songs")) renderSetlist();
    renderPresetCurrent();
    const list = $("preset-list");
    list.textContent = "";
    if (!presets.length) {
      const li = document.createElement("li");
      li.className = "hint";
      li.textContent = "No presets yet. Set up the click, then Save as new.";
      list.append(li);
    }
    for (const p of presets) {
      const li = document.createElement("li");
      li.className = "preset-item";
      const load = document.createElement("button");
      load.type = "button";
      load.className = "preset-load";
      load.setAttribute("aria-current", String(p.id === settings.presetId));
      const name = document.createElement("span"); name.className = "name"; name.textContent = p.name;
      const sum = document.createElement("span"); sum.className = "sum"; sum.textContent = presetSummary(p);
      load.append(name, sum);
      load.addEventListener("click", () => { if (!presetUI.editing) loadPreset(p); });
      li.append(load);
      if (presetUI.editing) {
        const ren = document.createElement("button");
        ren.type = "button"; ren.className = "btn"; ren.textContent = "Rename";
        ren.addEventListener("click", () => openPresetName("rename", p));
        const del = document.createElement("button");
        del.type = "button"; del.className = "btn danger";
        del.textContent = presetUI.armedDelete === p.id ? "Delete?" : "Delete";
        del.setAttribute("aria-label", presetUI.armedDelete === p.id ? `Tap again to delete ${p.name}` : `Delete ${p.name}`);
        del.addEventListener("click", () => {
          if (presetUI.armedDelete !== p.id) { presetUI.armedDelete = p.id; renderPresets(); return; }
          presets.splice(presets.indexOf(p), 1);
          chartDelete(p.id);
          if (settings.presetId === p.id) settings.presetId = null;
          presetUI.armedDelete = null;
          log(`Preset deleted: ${p.name}`);
          saveStore();
          renderPresets();
        });
        li.append(ren, del);
      }
      list.append(li);
    }
    const cur = currentPreset();
    const update = $("preset-update");
    update.disabled = !cur || samePreset(cur);
    update.textContent = cur ? `Update “${cur.name}”` : "Update preset";
    $("presets-edit").setAttribute("aria-pressed", String(presetUI.editing));
    $("presets-edit").textContent = presetUI.editing ? "Finish editing" : "Edit";
  }
  function loadPreset(p) {
    if (eng.form && (isRunning() || eng.status === "paused")) stop(); // another song ends this run
    if (eng.trainer) { eng.trainer = null; setTrainerStatus(""); }
    for (const k of PRESET_FIELDS) {
      const v = presetValue(p, k);
      if (v !== undefined) settings[k] = v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : v;
    }
    settings.mix = settings.mix ? cleanMix(settings.mix) : defaultMix();
    // A song can name a sound you have since deleted (or that isn't on this device).
    if (!allSounds().some((k) => k.id === settings.sound)) settings.sound = "wood";
    settings.presetId = p.id;
    log(`Preset loaded: ${p.name}`);
    renderTempo();
    renderSetup();
    renderGap();
    if ((isRunning() || eng.status === "paused") && eng.plan) eng.plan = eng.plan.withGaps(currentGaps());
    if (isRunning()) queueChange("pattern");
    renderBeats();
    renderTempoNote();
    saveStore();
    renderPresets();
    renderGroove();
    applyMix();
    closePresets();
  }
  function openPresetName(mode, p) {
    presetUI.renaming = mode === "rename" ? p.id : null;
    const input = $("preset-name-input");
    input.value = mode === "rename" ? p.name : `${fmtBpm(settings.bpm)} BPM ${currentMeter().label}`;
    $("preset-save-form").hidden = false;
    $("preset-actions").hidden = true;
    $("preset-save-confirm").textContent = mode === "rename" ? "Rename" : "Save";
    input.focus();
    input.select();
  }
  function closePresetName() {
    $("preset-save-form").hidden = true;
    $("preset-actions").hidden = false;
    presetUI.renaming = null;
  }
  $("preset-save-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("preset-name-input").value.trim();
    if (!name) { $("preset-name-input").focus(); return; }
    if (presetUI.renaming) {
      const p = presets.find((x) => x.id === presetUI.renaming);
      if (p) { log(`Preset renamed: ${p.name} → ${name}`); p.name = name; }
    } else {
      const p = { id: `p-${Date.now().toString(36)}`, name, ...snapshot() };
      presets.push(p);
      settings.presetId = p.id;
      log(`Preset saved: ${name}`, "info");
      showToast(`Saved “${name}”`);
    }
    closePresetName();
    saveStore();
    renderPresets();
  });
  $("preset-save-cancel").addEventListener("click", closePresetName);
  $("preset-save-new").addEventListener("click", () => openPresetName("new"));
  $("preset-update").addEventListener("click", () => {
    const p = currentPreset();
    if (!p) return;
    Object.assign(p, snapshot());
    log(`Preset updated: ${p.name}`, "info");
    showToast(`Updated “${p.name}”`);
    saveStore();
    renderPresets();
  });
  $("presets-edit").addEventListener("click", () => { presetUI.editing = !presetUI.editing; presetUI.armedDelete = null; renderPresets(); });
  function openPresets(anchor) {
    presetUI.lastFocus = document.activeElement;
    presetUI.anchor = anchor;
    presetUI.editing = false;
    presetUI.armedDelete = null;
    closePresetName();
    renderPresets();
    const el = $("presets");
    el.hidden = false;
    $("open-presets").setAttribute("aria-expanded", "true");
    const a = anchor.getBoundingClientRect();
    const left = Math.min(Math.max(16, a.right - el.offsetWidth), window.innerWidth - el.offsetWidth - 16);
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(16, a.bottom + 8)}px`;
    $("presets-title").setAttribute("tabindex", "-1");
    $("presets-title").focus({ preventScroll: true });
  }
  function closePresets() {
    if ($("presets").hidden) return;
    $("presets").hidden = true;
    $("open-presets").setAttribute("aria-expanded", "false");
    if (presetUI.lastFocus && document.contains(presetUI.lastFocus)) presetUI.lastFocus.focus({ preventScroll: true });
  }
  $("open-presets").addEventListener("click", (e) => ($("presets").hidden ? openPresets(e.currentTarget) : closePresets()));
  $("open-presets-sheet").addEventListener("click", () => { closeSettings(); openPresets($("open-settings")); });
  $("presets-close").addEventListener("click", closePresets);
  document.addEventListener("pointerdown", (e) => {
    if (!$("presets").hidden && !e.target.closest("#presets, #open-presets, #open-presets-sheet, .transport")) closePresets();
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("presets").hidden && $("preset-save-form").hidden) closePresets(); });

  // ---------- custom meter editor ----------
  // Beats, beat note, grouping and subdivision, applied as you edit (a change while
  // playing lands on the next bar like any meter change). The result is a meter id
  // (see findMeter); "Save to my meters" only adds it to the chip row.
  const CUSTOM_CHIP_ID = "__custom-meter";
  function meterChoices(currentId, withEditor = false) {
    const extra = [...new Set([...userMeters, currentId])].filter((id) => !METERS.some((m) => m.id === id) && findMeter(id));
    const items = METERS.concat(extra.map(findMeter)).map((m) => ({ ...m, label: m.label || m.id }));
    if (withEditor) items.push({ id: CUSTOM_CHIP_ID, label: "Custom…", spoken: "Custom meter: set the beats, beat note and grouping" });
    return items;
  }
  const me = { open: false, num: 7, den: 8, grouping: [2, 2, 3], lastFocus: null, removeArmed: false, removeTimer: null };
  const ME_NOTES = [
    { id: 2, label: "2", spoken: "Half note" }, { id: 4, label: "4", spoken: "Quarter note" }, { id: 8, label: "8", spoken: "Eighth note" },
    { id: 16, label: "16", spoken: "Sixteenth note" }, { id: 32, label: "32", spoken: "Thirty-second note" },
  ];
  const BEAT_UNIT_NAMES = { 0.5: "half", 0.25: "quarter", 0.125: "eighth", 0.0625: "sixteenth", 0.03125: "thirty-second", 0.75: "dotted half", 0.375: "dotted quarter", 0.1875: "dotted eighth", 0.09375: "dotted sixteenth" };
  const meId = () => meterIdFor(me.num, me.den, me.grouping);
  function openMeterEditor() {
    if (settings.workspace !== "click") return;
    me.lastFocus = document.activeElement;
    const m = currentMeter();
    me.num = m.num; me.den = m.den; me.grouping = m.grouping.slice();
    me.removeArmed = false;
    if (!$("settings").hidden) closeSettings();
    closePresets();
    closePolyEditor();
    closeTrainerEditor();
    closeFormEditor();
    closeTimingPanels();
    closeProgress();
    me.open = true;
    $("meter-editor").hidden = false;
    renderSetup();
    $("me-title").focus({ preventScroll: true });
  }
  function closeMeterEditor() {
    if (!me.open) return;
    me.open = false;
    $("meter-editor").hidden = true;
    const back = me.lastFocus && document.contains(me.lastFocus) && me.lastFocus.offsetParent ? me.lastFocus
      : [...document.querySelectorAll("#meter-chips .chip, #meter-chips-sheet .chip")].find((el) => el.offsetParent && el.textContent.startsWith("Custom"));
    if (back) back.focus({ preventScroll: true });
  }
  /** Make the edited meter the current one. */
  function meApply() {
    const id = meId();
    if (id === settings.meterId) return;
    settings.meterId = id;
    settings.accents = null;
    renderTempo(); queueChange("pattern"); renderBeats();
    const m = findMeter(id);
    log(`Custom meter: ${m.label}${m.note ? ` ${m.note}` : ""}`);
  }
  function meSetBeats(n) {
    n = Math.min(32, Math.max(1, Math.round(n)));
    if (n === me.num) return;
    me.num = n;
    me.grouping = T.defaultGrouping(n, me.den); // a new beat count starts from the usual grouping
    meApply(); renderSetup(); saveStore();
  }
  function meToggleStart(i) {
    const starts = new Set();
    let p = 0;
    for (const g of me.grouping) { starts.add(p); p += g; }
    if (starts.has(i)) starts.delete(i); else starts.add(i);
    const sorted = [...starts].sort((a, b) => a - b);
    me.grouping = sorted.map((st, k) => (k + 1 < sorted.length ? sorted[k + 1] : me.num) - st);
    meApply(); renderSetup(); saveStore();
  }
  function renderMeterEditor() {
    if (!me.open) return;
    const m = T.makeMeter(me.num, me.den, me.grouping);
    const id = meId();
    $("me-readout").textContent = `${m.num}/${m.den}`;
    const unit = BEAT_UNIT_NAMES[m.defaultBeatUnit] || "beat";
    $("me-readout-sub").textContent = `${m.grouping.every((g) => g === 1) ? "no grouping" : m.grouping.join("+")} · tempo counts ${unit} notes`;
    $("me-beats").textContent = String(me.num);
    $("me-beats-down").disabled = me.num <= 1;
    $("me-beats-up").disabled = me.num >= 32;
    renderChips($("me-den-chips"), ME_NOTES, (d) => d.id === me.den, (d) => { me.den = d.id; meApply(); });
    // Beat cells: a beat that starts a group is lit and set apart from the one before it.
    const row = $("me-groups");
    const had = document.activeElement && document.activeElement.closest && document.activeElement.closest("#me-groups") ? Number(document.activeElement.dataset.i) : -1;
    row.textContent = "";
    const starts = new Set();
    let p = 0;
    for (const g of m.grouping) { starts.add(p); p += g; }
    for (let i = 0; i < m.num; i++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "me-beat";
      b.dataset.i = String(i);
      b.textContent = String(i + 1);
      b.dataset.start = String(starts.has(i));
      if (i === 0) {
        b.disabled = true;
        b.setAttribute("aria-label", "Beat 1. Always starts the first group.");
      } else {
        b.setAttribute("aria-pressed", String(starts.has(i)));
        b.setAttribute("aria-label", `Beat ${i + 1} starts a group`);
        b.addEventListener("click", () => meToggleStart(i));
      }
      row.append(b);
    }
    if (had > 0) { const again = row.querySelector(`[data-i="${had}"]`); if (again) again.focus({ preventScroll: true }); }
    const options = T.groupingSuggestions(m.num, m.den).map((g) => ({ id: g.join("+"), label: g.every((x) => x === 1) ? "Every beat" : g.join("+"), grouping: g }));
    renderChips($("me-group-chips"), options, (x) => x.id === m.grouping.join("+"), (x) => { me.grouping = x.grouping.slice(); meApply(); });
    const builtin = METERS.some((x) => x.id === id), saved = userMeters.includes(id);
    $("me-save").hidden = builtin || saved;
    $("me-remove").hidden = !saved;
    if (!saved || !me.removeArmed) $("me-remove").textContent = "Remove from my meters";
    $("me-status").textContent = builtin ? "This one is already on the meter row."
      : saved ? "Saved in your meters."
      : "Not saved yet. Save it to keep it on the meter row.";
    if (isRunning()) $("me-status").textContent += " While playing, a change lands on the next bar.";
  }
  $("me-done").addEventListener("click", closeMeterEditor);
  $("me-beats-down").addEventListener("click", () => meSetBeats(me.num - 1));
  $("me-beats-up").addEventListener("click", () => meSetBeats(me.num + 1));
  $("me-beats").addEventListener("click", () => openKeypad({
    title: "Beats per bar", value: me.num, min: 1, max: 32, decimals: 0, unit: "", anchor: $("me-beats"), onSet: (v) => meSetBeats(v),
  }));
  $("me-save").addEventListener("click", () => {
    const id = meId();
    if (userMeters.length >= USER_METER_MAX) { $("me-status").textContent = `You can keep ${USER_METER_MAX} meters. Remove one first.`; return; }
    if (!userMeters.includes(id)) userMeters.push(id);
    saveStore(); renderSetup();
    showToast(`Saved ${findMeter(id).label} ${findMeter(id).note}`.trim());
  });
  $("me-remove").addEventListener("click", () => {
    const id = meId();
    if (!me.removeArmed) {
      me.removeArmed = true;
      $("me-remove").textContent = "Tap again to remove";
      clearTimeout(me.removeTimer);
      me.removeTimer = setTimeout(() => { me.removeArmed = false; renderMeterEditor(); }, 3000);
      return;
    }
    me.removeArmed = false;
    userMeters = userMeters.filter((x) => x !== id);
    saveStore(); renderSetup();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && me.open && $("keypad").hidden) closeMeterEditor(); });

  // ---------- cross rhythm (a polyrhythm layer, D-047) ----------
  // `polyNotes` evenly spaced notes in the time of `polyBeats` beats, started again on every
  // bar line, on their own sound and mixer channel. The first note of each cycle is accented.
  // Changes made while playing land on the next bar line.
  const POLY_PRESETS = [{ notes: 3, beats: 2 }, { notes: 3, beats: 4 }, { notes: 4, beats: 3 }, { notes: 5, beats: 4 }, { notes: 7, beats: 4 }];
  const POLY_MAX = 16;
  const polyActive = () => settings.polyOn && settings.workspace !== "practice" && !rt.active;
  const polySnapshot = () => ({ on: polyActive(), notes: settings.polyNotes, beats: settings.polyBeats, sound: settings.polySound });
  /** Notes that start inside one bar of the current meter. */
  function polyPerBar(meter = currentMeter()) {
    const period = (settings.polyBeats * meter.defaultBeatUnit) / settings.polyNotes;
    return Math.ceil((meter.num * meter.unitWhole) / period - 1e-9);
  }
  function emitPoly(cfg, from, to) {
    if (!cfg || !cfg.on || !(to > from)) return;
    const kit = kitBuffers(cfg.sound), ctx = eng.ctx;
    for (const h of eng.plan.polyEventsIn(from, to, { notes: cfg.notes, beats: cfg.beats })) {
      const src = ctx.createBufferSource();
      src.buffer = pickTake(kit, h.level === 2 ? L.downbeat : L.normal);
      src.connect(eng.bus.poly.in);
      src.start(h.time);
      eng.sources.add(src);
      src.onended = () => eng.sources.delete(src);
      eng.polyVisual.push({ time: h.time, index: h.index });
    }
  }
  function schedulePoly(from, to) {
    if (!eng.polyCfg && !eng.polyNext) return;
    if (eng.polyNext) {
      const pos = eng.plan.firstBoundaryAtOrAfter(from, "bar");
      const at = pos ? eng.plan.timeOf(pos) : null;
      if (at !== null && at < to) {
        emitPoly(eng.polyCfg, from, at);
        eng.polyCfg = eng.polyNext;
        eng.polyNext = null;
        emitPoly(eng.polyCfg, at, to);
        return;
      }
    }
    emitPoly(eng.polyCfg, from, to);
  }
  /** Something about the cross rhythm changed: while playing it lands on the next bar line. */
  function onPolyChanged() {
    if (isRunning()) eng.polyNext = polySnapshot();
    if (eng.ctx && polyActive()) kitBuffers(settings.polySound);
  }
  function lightPoly(index) {
    const row = $("poly-row");
    if (!row || row.hidden) return;
    for (const dot of row.children) dot.dataset.on = String(Number(dot.dataset.i) === index);
  }
  function polySummary() {
    if (!settings.polyOn) return "Off";
    const n = settings.polyNotes, b = settings.polyBeats;
    return `${n} ${n === 1 ? "note" : "notes"} in the time of ${b} ${b === 1 ? "beat" : "beats"} · ${polyPerBar()} a bar`;
  }
  function renderPoly() {
    const isPreset = (x) => x.notes === settings.polyNotes && x.beats === settings.polyBeats;
    const items = [{ id: "off", label: "Off", spoken: "Cross rhythm off" }]
      .concat(POLY_PRESETS.map((x) => ({ ...x, id: `${x.notes}:${x.beats}`, label: `${x.notes} over ${x.beats}`, spoken: `${x.notes} notes over ${x.beats} beats` })));
    if (settings.polyOn && !POLY_PRESETS.some(isPreset)) {
      items.push({ id: `${settings.polyNotes}:${settings.polyBeats}`, notes: settings.polyNotes, beats: settings.polyBeats, label: `${settings.polyNotes} over ${settings.polyBeats}`, spoken: `${settings.polyNotes} notes over ${settings.polyBeats} beats` });
    }
    items.push({ id: "__custom", label: "Custom…", spoken: "Custom cross rhythm: set the notes and beats" });
    const on = (x) => (x.id === "off" ? !settings.polyOn : x.id !== "__custom" && settings.polyOn && isPreset(x));
    chip(["poly-chips", "poly-chips-sheet"], items, on, (x) => {
      if (x.id === "__custom") { openPolyEditor(); return; }
      if (x.id === "off") settings.polyOn = false;
      else { settings.polyOn = true; settings.polyNotes = x.notes; settings.polyBeats = x.beats; }
      onPolyChanged();
    });
    for (const id of ["poly-summary", "poly-summary-sheet"]) { const el = $(id); if (el) el.textContent = polySummary(); }
    // A dot for every note in the bar, lit as it sounds.
    const row = $("poly-row");
    const perBar = polyPerBar();
    const show = settings.polyOn && settings.workspace === "click" && perBar <= 48;
    row.hidden = !show;
    if (!show) { row.textContent = ""; row.dataset.key = ""; }
    else {
      const key = `${perBar}:${settings.polyNotes}`;
      if (row.dataset.key !== key) {
        row.dataset.key = key;
        row.textContent = "";
        for (let i = 0; i < perBar; i++) {
          const d = document.createElement("span");
          d.className = "poly-dot";
          d.dataset.i = String(i);
          d.dataset.accent = String(i % settings.polyNotes === 0);
          row.append(d);
        }
      }
      row.setAttribute("aria-label", `Cross rhythm: ${polySummary()}`);
    }
    renderPolyEditor();
  }

  const pe = { open: false, lastFocus: null };
  function openPolyEditor() {
    if (settings.workspace !== "click") return;
    pe.lastFocus = document.activeElement;
    if (!$("settings").hidden) closeSettings();
    closePresets();
    closeMeterEditor();
    closeTrainerEditor();
    closeFormEditor();
    closeTimingPanels();
    closeProgress();
    if (!settings.polyOn) { settings.polyOn = true; onPolyChanged(); saveStore(); }
    pe.open = true;
    $("poly-editor").hidden = false;
    renderSetup();
    $("pe-title").focus({ preventScroll: true });
  }
  function closePolyEditor() {
    if (!pe.open) return;
    pe.open = false;
    $("poly-editor").hidden = true;
    const back = pe.lastFocus && document.contains(pe.lastFocus) && pe.lastFocus.offsetParent ? pe.lastFocus
      : [...document.querySelectorAll("#poly-chips .chip, #poly-chips-sheet .chip")].find((el) => el.offsetParent && el.textContent.startsWith("Custom"));
    if (back) back.focus({ preventScroll: true });
  }
  function renderPolyEditor() {
    if (!pe.open) return;
    $("pe-readout").textContent = `${settings.polyNotes}:${settings.polyBeats}`;
    $("pe-readout-sub").textContent = polySummary();
    $("pe-notes").textContent = String(settings.polyNotes);
    $("pe-beats").textContent = String(settings.polyBeats);
    $("pe-notes-down").disabled = settings.polyNotes <= 1;
    $("pe-notes-up").disabled = settings.polyNotes >= POLY_MAX;
    $("pe-beats-down").disabled = settings.polyBeats <= 1;
    $("pe-beats-up").disabled = settings.polyBeats >= POLY_MAX;
    const sounds = allSounds().map((k) => ({ id: k.id, label: k.label, note: k.recorded ? "recorded" : "synthesized" }));
    renderChips($("pe-sound-chips"), sounds, (k) => k.id === settings.polySound, (k) => {
      settings.polySound = k.id;
      onPolyChanged();
      if (!isRunning()) previewPoly();
    });
    const vol = settings.mix.poly.v;
    if (Number($("pe-volume").value) !== vol) $("pe-volume").value = String(vol);
    $("pe-volume-out").textContent = String(vol);
    $("pe-status").textContent = isRunning() ? "While playing, a change lands on the next bar." : "";
  }
  function peSet(key, n) {
    n = Math.min(POLY_MAX, Math.max(1, Math.round(n)));
    if (n === settings[key]) return;
    settings[key] = n;
    onPolyChanged(); renderSetup(); saveStore();
  }
  /** Two bars of the click with the cross rhythm on top, at the current tempo. Only while stopped. */
  let polyPreviewSources = [];
  async function previewPoly() {
    if (isRunning()) return;
    try {
      setAudioSession();
      ensureAudio();
      if (eng.ctx.state !== "running") await eng.ctx.resume();
      if (eng.ctx.state !== "running" || isRunning()) return;
      for (const src of polyPreviewSources) { try { src.stop(); } catch { /* done */ } }
      polyPreviewSources = [];
      const ctx = eng.ctx;
      const plan = T.PlaybackPlan.click({ pattern: currentPattern(), tempo: currentTempo(), startTime: ctx.currentTime + 0.08 });
      const end = plan.startTimeOfBar(2);
      const click = kitBuffers(settings.sound), cross = kitBuffers(settings.polySound);
      const play = (buf, dest, time) => { const src = ctx.createBufferSource(); src.buffer = buf; src.connect(dest); src.start(time); polyPreviewSources.push(src); };
      for (const e of plan.eventsIn(plan.startTime, end)) play(pickTake(click, e.level), e.level === L.sub ? eng.subGain : eng.bus.click.in, e.time);
      for (const h of plan.polyEventsIn(plan.startTime, end, { notes: settings.polyNotes, beats: settings.polyBeats })) play(pickTake(cross, h.level === 2 ? L.downbeat : L.normal), eng.bus.poly.in, h.time);
    } catch (e) { log(`Preview failed: ${e.message}`, "warn"); }
  }
  $("pe-done").addEventListener("click", closePolyEditor);
  $("pe-hear").addEventListener("click", () => { if (!isRunning()) previewPoly(); });
  $("pe-off").addEventListener("click", () => { settings.polyOn = false; onPolyChanged(); saveStore(); closePolyEditor(); renderSetup(); });
  for (const [key, name] of [["polyNotes", "notes"], ["polyBeats", "beats"]]) {
    $(`pe-${name}-down`).addEventListener("click", () => peSet(key, settings[key] - 1));
    $(`pe-${name}-up`).addEventListener("click", () => peSet(key, settings[key] + 1));
    $(`pe-${name}`).addEventListener("click", () => openKeypad({
      title: name === "notes" ? "Notes in the cycle" : "Beats the cycle lasts", value: settings[key], min: 1, max: POLY_MAX, decimals: 0, unit: "", anchor: $(`pe-${name}`), onSet: (v) => peSet(key, v),
    }));
  }
  $("pe-volume").addEventListener("input", (e) => {
    settings.mix = { ...settings.mix, poly: { ...settings.mix.poly, v: Number(e.target.value) } };
    $("pe-volume-out").textContent = String(settings.mix.poly.v);
    applyMix();
    renderMixer();
    saveStore();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && pe.open && $("keypad").hidden) closePolyEditor(); });

  // ---------- tempo trainer (bar-based speed trainer, D-048) ----------
  // Every `trainerEvery` bars the tempo moves `trainerAmount` BPM toward `trainerTarget`
  // (up or down), always on a bar line; at the target it holds, stops, or turns back.
  // The tempo you started at comes back on Stop. A tempo you change by hand becomes the
  // new place to step from. Not used in Practice (routines have their own ladder).
  const TRAINER_ENDS = [{ id: "hold", label: "Hold at target" }, { id: "stop", label: "Stop at target" }, { id: "bounce", label: "Back and forth" }];
  const trainerStep = () => (settings.trainerUp ? 1 : -1) * settings.trainerAmount;
  /** Settings the stepping logic needs, or null when the trainer is off or has nothing to do. */
  function trainerConfig(base = settings.bpm) {
    if (!settings.trainerOn || settings.workspace === "practice" || rt.active || formActive()) return null;
    const step = trainerStep();
    if ((settings.trainerTarget - base) * Math.sign(step) <= 0) return null; // the target must lie ahead of the start
    return { step, target: settings.trainerTarget, base, end: settings.trainerEnd };
  }
  function startTrainer(isResume) {
    const prev = isResume ? eng.trainer : null;
    const base = prev ? prev.base : settings.bpm;
    if (!trainerConfig(base)) { eng.trainer = null; return; }
    // On Resume the count of bars restarts and the tempo carries on from where it was.
    eng.trainer = {
      base, bpm: settings.bpm, dir: prev ? prev.dir : 1, nextBar: settings.trainerEvery, stopAt: null,
      visual: [], ui: { dir: prev ? prev.dir : 1, nextBar: settings.trainerEvery, holding: false, stopBar: null },
    };
  }
  function endTrainer() {
    const tr = eng.trainer;
    eng.trainer = null;
    setTrainerStatus("");
    if (tr && settings.bpm !== tr.base) { settings.bpm = tr.base; renderTempo(); }
  }
  /** Called by the scheduler for the next window: queue the tempo steps that start inside it. */
  function trainerAdvance(to) {
    const tr = eng.trainer;
    if (!tr) return to;
    const cfg = trainerConfig(tr.base);
    if (!cfg) return to;
    for (let guard = 0; guard < 64; guard++) {
      if (tr.stopAt !== null) return Math.min(to, tr.stopAt);
      const at = eng.plan.timeOf({ bar: tr.nextBar, grid: 0 });
      if (at === null || at >= to) break;
      const r = T.trainerNext({ bpm: tr.bpm, dir: tr.dir }, cfg);
      if (r.stop) { tr.stopAt = at; tr.visual.push({ bar: tr.nextBar, kind: "stop" }); return Math.min(to, at); }
      if (r.bpm !== tr.bpm) {
        const unit = eng.plan.segments[eng.plan.segments.length - 1].tempo.beatUnit;
        eng.plan = eng.plan.changingTempoAt(T.makeTempo(r.bpm, unit), { bar: tr.nextBar, grid: 0 });
        tr.visual.push({ bar: tr.nextBar, kind: "step", bpm: r.bpm, dir: r.dir });
        tr.heldReported = false;
        log(`Trainer: ${fmtBpm(r.bpm)} BPM from bar ${tr.nextBar + eng.barOffset + 1}`);
      } else if (r.held && !tr.heldReported) {
        tr.heldReported = true;
        tr.visual.push({ bar: tr.nextBar, kind: "hold", bpm: r.bpm });
      }
      tr.bpm = r.bpm;
      tr.dir = r.dir;
      tr.nextBar += settings.trainerEvery;
    }
    return tr.stopAt !== null ? Math.min(to, tr.stopAt) : to;
  }
  /** Called every frame while running: show a step when it is heard, finish a run when its bar line arrives. */
  function trainerFrame(audioTime) {
    const tr = eng.trainer;
    while (tr.visual.length && eng.currentBar !== null && eng.currentBar >= tr.visual[0].bar) {
      const ev = tr.visual.shift();
      if (ev.kind === "step") {
        settings.bpm = ev.bpm;
        tr.ui.dir = ev.dir;
        tr.ui.nextBar = ev.bar + settings.trainerEvery;
        tr.ui.holding = false;
        tr.ui.turning = false;
        // On the target already: say what happens at the next bar block, not "+N".
        if (ev.dir > 0 && (ev.bpm - settings.trainerTarget) * Math.sign(trainerStep()) > -1e-9) {
          if (settings.trainerEnd === "hold") tr.ui.holding = true;
          else if (settings.trainerEnd === "stop") tr.ui.stopBar = tr.ui.nextBar;
          else tr.ui.turning = true;
        }
        renderTempo();
        eng.nowNote = { text: `Trainer: ${fmtBpm(ev.bpm)} BPM`, untilBar: ev.bar + 1 };
        renderTempoNote();
      } else if (ev.kind === "hold") tr.ui.holding = true;
      else tr.ui.stopBar = ev.bar;
    }
    if (tr.stopAt !== null && audioTime >= tr.stopAt) {
      const at = fmtBpm(settings.bpm), base = fmtBpm(tr.base);
      stop();
      showToast(`Trainer finished at ${at} BPM. Tempo back to ${base}.`);
      return;
    }
    if (eng.currentBar === null) return;
    const bars = (n) => `${n} ${n === 1 ? "bar" : "bars"}`;
    const left = (bar) => Math.max(0, bar - eng.currentBar);
    const amount = settings.trainerAmount, sign = Math.sign(trainerStep()) * tr.ui.dir > 0 ? "+" : "−";
    setTrainerStatus(eng.currentBar < 0 ? "Trainer · starts after the count-in"
      : tr.ui.stopBar !== null ? `Trainer · stops in ${bars(left(tr.ui.stopBar))}`
      : tr.ui.holding ? `Trainer · holding at ${fmtBpm(settings.bpm)} BPM`
      : tr.ui.turning ? `Trainer · turns back in ${bars(left(tr.ui.nextBar))}`
      : `Trainer · ${sign}${amount} BPM in ${bars(left(tr.ui.nextBar))}`);
  }
  function setTrainerStatus(text) {
    const el = $("trainer-status");
    if (!el) return;
    el.hidden = !text;
    if (el.textContent !== text) el.textContent = text;
  }
  function trainerSummary() {
    if (!settings.trainerOn) return "Off";
    const sign = settings.trainerUp ? "+" : "−";
    const end = TRAINER_ENDS.find((e) => e.id === settings.trainerEnd).label.toLowerCase();
    const base = eng.trainer ? eng.trainer.base : settings.bpm;
    const ahead = (settings.trainerTarget - base) * (settings.trainerUp ? 1 : -1) > 0;
    return `${sign}${settings.trainerAmount} BPM every ${settings.trainerEvery} ${settings.trainerEvery === 1 ? "bar" : "bars"} until ${settings.trainerTarget} · ${end}${ahead ? "" : ` · the target must be ${settings.trainerUp ? "above" : "below"} the starting tempo (${fmtBpm(base)})`}`;
  }
  function renderTrainer() {
    const items = [{ id: "off", label: "Off", spoken: "Tempo trainer off" }, { id: "on", label: "On", spoken: "Tempo trainer on" }, { id: "setup", label: "Set up…", spoken: "Set up the tempo trainer" }];
    chip(["trainer-chips", "trainer-chips-sheet"], items, (x) => (x.id === "off" ? !settings.trainerOn : x.id === "on" && settings.trainerOn), (x) => {
      if (x.id === "setup") { openTrainerEditor(); return; }
      if (x.id === "on") trainerEnable(); else settings.trainerOn = false;
    });
    for (const id of ["trainer-summary", "trainer-summary-sheet"]) { const el = $(id); if (el) el.textContent = trainerSummary(); }
    renderTrainerEditor();
  }
  /** Turn it on; pick a sensible target when the saved one is not ahead of the current tempo. */
  function trainerEnable() {
    settings.trainerOn = true;
    const sign = settings.trainerUp ? 1 : -1;
    if ((settings.trainerTarget - settings.bpm) * sign <= 0) settings.trainerTarget = Math.round(Math.min(300, Math.max(20, settings.bpm + sign * 40)));
  }

  const te = { open: false, lastFocus: null };
  function openTrainerEditor() {
    if (settings.workspace !== "click") return;
    te.lastFocus = document.activeElement;
    if (!$("settings").hidden) closeSettings();
    closePresets();
    closeMeterEditor();
    closePolyEditor();
    closeFormEditor();
    closeTimingPanels();
    closeProgress();
    if (!settings.trainerOn) { trainerEnable(); saveStore(); }
    te.open = true;
    $("trainer-editor").hidden = false;
    renderSetup();
    $("te-title").focus({ preventScroll: true });
  }
  function closeTrainerEditor() {
    if (!te.open) return;
    te.open = false;
    $("trainer-editor").hidden = true;
    const back = te.lastFocus && document.contains(te.lastFocus) && te.lastFocus.offsetParent ? te.lastFocus
      : [...document.querySelectorAll("#trainer-chips .chip, #trainer-chips-sheet .chip")].find((el) => el.offsetParent && el.textContent.startsWith("Set up"));
    if (back) back.focus({ preventScroll: true });
  }
  function renderTrainerEditor() {
    if (!te.open) return;
    const sign = settings.trainerUp ? "+" : "−";
    $("te-readout").textContent = `${sign}${settings.trainerAmount}`;
    $("te-readout-sub").textContent = trainerSummary().replace(/^[+−]\d+ BPM /, "");
    $("te-amount").textContent = String(settings.trainerAmount);
    $("te-every").textContent = String(settings.trainerEvery);
    $("te-target").textContent = String(settings.trainerTarget);
    $("te-amount-down").disabled = settings.trainerAmount <= 1;
    $("te-amount-up").disabled = settings.trainerAmount >= 50;
    $("te-every-down").disabled = settings.trainerEvery <= 1;
    $("te-every-up").disabled = settings.trainerEvery >= 64;
    renderChips($("te-dir-chips"), [{ id: "up", label: "Speed up", spoken: "Speed up toward the target" }, { id: "down", label: "Slow down", spoken: "Slow down toward the target" }],
      (x) => (x.id === "up") === settings.trainerUp, (x) => {
        settings.trainerUp = x.id === "up";
        trainerEnable(); // moves a target that is now on the wrong side
      });
    renderChips($("te-end-chips"), TRAINER_ENDS, (x) => x.id === settings.trainerEnd, (x) => { settings.trainerEnd = x.id; });
    $("te-status").textContent = eng.trainer ? "Running: a change here applies from the next step." : `Starts from the current tempo, ${fmtBpm(settings.bpm)} BPM. Stop brings that tempo back.`;
  }
  function teSet(key, n, lo, hi) {
    n = Math.min(hi, Math.max(lo, Math.round(n)));
    if (n === settings[key]) return;
    settings[key] = n;
    renderSetup(); saveStore();
  }
  $("te-done").addEventListener("click", closeTrainerEditor);
  $("te-off").addEventListener("click", () => { settings.trainerOn = false; saveStore(); closeTrainerEditor(); renderSetup(); });
  for (const [key, name, lo, hi, title] of [["trainerAmount", "amount", 1, 50, "BPM per step"], ["trainerEvery", "every", 1, 64, "Bars per step"], ["trainerTarget", "target", 20, 300, "Target tempo"]]) {
    if (name !== "target") {
      $(`te-${name}-down`).addEventListener("click", () => teSet(key, settings[key] - 1, lo, hi));
      $(`te-${name}-up`).addEventListener("click", () => teSet(key, settings[key] + 1, lo, hi));
    }
    $(`te-${name}`).addEventListener("click", () => openKeypad({ title, value: settings[key], min: lo, max: hi, decimals: 0, unit: name === "target" ? "BPM" : "", anchor: $(`te-${name}`), onSet: (v) => teSet(key, v, lo, hi) }));
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && te.open && $("keypad").hidden) closeTrainerEditor(); });

  // ---------- song form: sections and setlist play (D-050) ----------
  // A song can be played from a list of sections, each with its own bars, tempo (optionally
  // ramping to another tempo, a step every beat), meter and subdivision. The click follows the
  // sections from the first bar to the last; the big tempo and the beat row follow along. When a
  // song ends it stops, waits with the next song loaded, or rolls into the next song with its
  // count-in. Not used in Practice.
  const SONG_ENDS = [
    { id: "stop", label: "Stop", spoken: "Stop when the song ends" },
    { id: "wait", label: "Next song ready", spoken: "Load the next song and wait" },
    { id: "next", label: "Play next song", spoken: "Play the next song with its count-in" },
  ];
  /** Saved or imported sections, made safe to play (also used while loading settings). */
  function cleanSections(list) {
    if (!Array.isArray(list)) return [];
    const num = (v) => (Number.isFinite(v) && v >= 20 && v <= 300 ? Math.round(v * 100) / 100 : null);
    return list.slice(0, FORM_MAX_SECTIONS).map((x, i) => {
      if (!x || typeof x !== "object") return null;
      const bars = Number.isInteger(x.bars) && x.bars >= 1 && x.bars <= FORM_MAX_BARS ? x.bars : null;
      const bpm = num(x.bpm);
      if (!bars || bpm === null) return null;
      const bpmEnd = num(x.bpmEnd);
      return {
        name: typeof x.name === "string" && x.name.trim() ? x.name.trim().slice(0, 24) : `Section ${i + 1}`,
        bars, bpm, bpmEnd: bpmEnd === null || bpmEnd === bpm ? null : bpmEnd,
        meterId: findMeter(x.meterId) ? x.meterId : "4/4",
        subdivision: SUBDIVISIONS.includes(x.subdivision) ? x.subdivision : 1,
      };
    }).filter(Boolean);
  }
  const formActive = () => settings.formOn && settings.formSections.length > 0 && settings.workspace !== "practice" && !rt.active;
  const formLockedToast = () => showToast("A song form is on. Turn it off or edit the sections to change this.");
  /** Sections as the timing core wants them. */
  function toFormSections(list = settings.formSections) {
    return list.map((x) => { const d = findMeter(x.meterId) || METERS[0]; return { bars: x.bars, bpm: x.bpm, bpmEnd: x.bpmEnd, meter: T.makeMeter(d.num, d.den, d.grouping), subdivision: x.subdivision }; });
  }
  function formDuration(list = settings.formSections) {
    try { return list.length ? T.formPlan(toFormSections(list)).endTime : 0; } catch { return 0; }
  }
  /** Set up a run: from the top, or on Resume from the start of the section that was playing. */
  function formStart(isResume) {
    const prev = isResume ? eng.form : null;
    const from = prev && prev.resumeFrom !== null ? prev.resumeFrom : 0;
    const names = settings.formSections.slice(from);
    const defs = toFormSections(names);
    const first = defs[0];
    eng.form = {
      base: prev ? prev.base : settings.bpm, from, sections: settings.formSections.slice(), allStarts: T.formStarts(toFormSections()),
      endTime: null, resumeFrom: null, lastSection: -1,
    };
    return {
      pattern: T.makePattern({ meter: first.meter, subdivision: first.subdivision, swing: settings.swing }),
      tempo: T.makeTempo(first.bpm, first.meter.defaultBeatUnit),
      build: (countIn, startTime) => T.formPlan(defs, { swing: settings.swing, countInBars: countIn, startTime, gaps: currentGaps() }),
    };
  }
  function formSectionAt(planBar) {
    const f = eng.form;
    if (!f || planBar === null || planBar < 0) return f ? f.from : 0;
    const global = f.allStarts[f.from] + planBar;
    let i = 0;
    while (i + 1 < f.allStarts.length && f.allStarts[i + 1] <= global) i++;
    return i;
  }
  function endForm() {
    const f = eng.form;
    eng.form = null;
    if (f && settings.bpm !== f.base) { settings.bpm = f.base; renderTempo(); }
    renderForm();
  }
  function setFormStatus(text) {
    const el = $("form-status");
    if (!el) return;
    el.hidden = !text;
    if (el.textContent !== text) el.textContent = text;
  }
  function formIdleText() {
    if (!formActive()) return "";
    const n = settings.formSections.length, bars = settings.formSections.reduce((a, x) => a + x.bars, 0);
    return `Song form · ${n} ${n === 1 ? "section" : "sections"} · ${bars} bars · ${fmtClock(formDuration())}`;
  }
  /** Every frame while a form plays: follow the tempo and section being heard, and end the song on time. */
  function formFrame(audioTime, latest) {
    const f = eng.form;
    if (f.endTime !== null && audioTime >= f.endTime) { songFinished(); return true; }
    if (latest && latest.role === "music") {
      const seg = eng.plan.segments[latest.segment];
      if (seg && seg.tempo.bpm !== settings.bpm) { settings.bpm = seg.tempo.bpm; renderTempo(); }
    }
    if (eng.currentBar === null) return false;
    if (eng.currentBar < 0) { setFormStatus(`Song form · count-in, then ${f.sections[f.from].name}`); return false; }
    const i = formSectionAt(eng.currentBar), sec = f.sections[i], next = f.sections[i + 1];
    const k = f.allStarts[f.from] + eng.currentBar - f.allStarts[i];
    setFormStatus(`${sec.name} · bar ${k + 1} of ${sec.bars}${next ? ` · next: ${next.name}` : " · last section"}`);
    if (i !== f.lastSection) {
      f.lastSection = i;
      const d = findMeter(sec.meterId);
      eng.nowNote = { text: `${sec.name}: ${fmtBpm(sec.bpm)}${sec.bpmEnd ? ` to ${fmtBpm(sec.bpmEnd)}` : ""} BPM, ${d.label}`, untilBar: eng.currentBar + 1 };
      renderTempoNote();
      renderLcd();
    }
    return false;
  }
  /** The song's last bar has sounded. */
  function songFinished() {
    const idx = presets.findIndex((p) => p.id === settings.presetId);
    const next = idx >= 0 ? presets[idx + 1] : null;
    if (settings.songEnd === "stop" || !next) {
      stop();
      showToast(settings.songEnd !== "stop" && !next ? "End of the setlist." : "Song finished.");
    } else if (settings.songEnd === "wait") {
      stop();
      loadPreset(next);
      showToast(`Next: ${next.name}. Press Play when you're ready.`);
    } else {
      // Roll into the next song: keep the audio session, load it, and start it with its count-in.
      silence();
      micFinish();
      endForm();
      setStatus("idle");
      loadPreset(next);
      showToast(`Next: ${next.name}`);
      start();
    }
  }

  // ---- chips and summary ----
  function formSummaryText() {
    if (!settings.formOn) return settings.formSections.length ? `Off · ${settings.formSections.length} ${settings.formSections.length === 1 ? "section" : "sections"} saved` : "Off";
    if (!settings.formSections.length) return "No sections yet";
    const parts = settings.formSections.slice(0, 4).map((x) => `${x.name} ${x.bars}`);
    const more = settings.formSections.length > 4 ? ` … +${settings.formSections.length - 4}` : "";
    return `${parts.join(" · ")}${more} — ${settings.formSections.reduce((a, x) => a + x.bars, 0)} bars, ${fmtClock(formDuration())}. The sections set the tempo and meter.`;
  }
  function formEnable() {
    settings.formOn = true;
    if (!settings.formSections.length) settings.formSections = [newSection(1)];
  }
  function newSection(n, from) {
    const base = from || { bars: 8, bpm: settings.bpm, bpmEnd: null, meterId: settings.meterId, subdivision: settings.subdivision };
    return { name: `Section ${n}`, bars: base.bars, bpm: base.bpm, bpmEnd: base.bpmEnd || null, meterId: base.meterId, subdivision: base.subdivision };
  }
  function renderForm() {
    const items = [{ id: "off", label: "Off", spoken: "Song form off" }, { id: "on", label: "On", spoken: "Song form on" }, { id: "edit", label: "Edit sections…", spoken: "Edit the song's sections" }];
    chip(["form-chips", "form-chips-sheet"], items, (x) => (x.id === "off" ? !settings.formOn : x.id === "on" && settings.formOn), (x) => {
      if (x.id === "edit") { openFormEditor(); return; }
      if (eng.form && x.id === "off") { showToast("Stop the song first."); return; }
      if (x.id === "on") formEnable(); else settings.formOn = false;
    });
    chip(["songend-chips-sheet", "fe-end-chips"], SONG_ENDS, (x) => x.id === settings.songEnd, (x) => { settings.songEnd = x.id; });
    for (const id of ["form-summary", "form-summary-sheet"]) { const el = $(id); if (el) el.textContent = formSummaryText(); }
    if (!eng.form) setFormStatus(formIdleText());
    renderFormEditor();
  }

  // ---- editor ----
  const fe = { open: false, lastFocus: null, deleteArmed: -1, deleteTimer: null };
  function openFormEditor() {
    if (settings.workspace !== "click") return;
    fe.lastFocus = document.activeElement;
    if (!$("settings").hidden) closeSettings();
    closePresets(); closeMeterEditor(); closePolyEditor(); closeTrainerEditor(); closeTimingPanels(); closeProgress();
    if (!settings.formSections.length) settings.formSections = [newSection(1)];
    fe.open = true;
    fe.deleteArmed = -1;
    $("form-editor").hidden = false;
    renderSetup();
    $("fe-title").focus({ preventScroll: true });
  }
  function closeFormEditor() {
    if (!fe.open) return;
    fe.open = false;
    $("form-editor").hidden = true;
    saveStore();
    const back = fe.lastFocus && document.contains(fe.lastFocus) && fe.lastFocus.offsetParent ? fe.lastFocus
      : [...document.querySelectorAll("#form-chips .chip, #form-chips-sheet .chip")].find((el) => el.offsetParent && el.textContent.startsWith("Edit"));
    if (back) back.focus({ preventScroll: true });
  }
  const fmtSection = (x) => `${x.name}, ${x.bars} ${x.bars === 1 ? "bar" : "bars"}, ${fmtBpm(x.bpm)}${x.bpmEnd ? ` to ${fmtBpm(x.bpmEnd)}` : ""} BPM`;
  function renderFormEditor() {
    if (!fe.open) return;
    const locked = isRunning() || eng.status === "paused";
    const list = settings.formSections;
    const bars = list.reduce((a, x) => a + x.bars, 0);
    $("fe-readout").textContent = String(list.length);
    $("fe-readout-sub").textContent = `${list.length === 1 ? "section" : "sections"} · ${bars} bars · ${fmtClock(formDuration())}`;
    $("fe-on").checked = settings.formOn;
    $("fe-on").disabled = locked;
    $("fe-add").disabled = locked || list.length >= FORM_MAX_SECTIONS;
    $("fe-from-setup").disabled = locked || list.length >= FORM_MAX_SECTIONS;
    $("fe-status").textContent = locked ? "Stop the click to edit the sections." : list.length >= FORM_MAX_SECTIONS ? `A song can have ${FORM_MAX_SECTIONS} sections.` : "";
    // Rebuild the rows, keeping the focus where it was.
    const active = document.activeElement && document.activeElement.closest && document.activeElement.closest("#fe-list") ? document.activeElement.dataset.k : null;
    const ol = $("fe-list");
    ol.textContent = "";
    list.forEach((x, i) => {
      const li = document.createElement("li");
      li.className = "fe-sec";
      li.setAttribute("aria-label", fmtSection(x));
      const key = (f) => `${i}:${f}`;
      const btn = (cls, text, label, field, onClick, extra = {}) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = cls; b.textContent = text; b.dataset.k = key(field);
        if (label) b.setAttribute("aria-label", label);
        b.disabled = locked || !!extra.disabled;
        b.addEventListener("click", onClick);
        return b;
      };
      const head = document.createElement("div");
      head.className = "fe-head";
      const num = document.createElement("span"); num.className = "fe-num"; num.textContent = String(i + 1); num.setAttribute("aria-hidden", "true");
      const name = document.createElement("input");
      name.type = "text"; name.className = "fe-name"; name.value = x.name; name.maxLength = 24; name.dataset.k = key("name");
      name.setAttribute("aria-label", `Section ${i + 1} name`); name.disabled = locked; name.autocomplete = "off"; name.enterKeyHint = "done";
      name.addEventListener("input", () => { x.name = name.value.trim() ? name.value.slice(0, 24) : x.name; li.setAttribute("aria-label", fmtSection(x)); saveStore(); $("fe-readout-sub").textContent = `${list.length === 1 ? "section" : "sections"} · ${bars} bars · ${fmtClock(formDuration())}`; for (const id of ["form-summary", "form-summary-sheet"]) { const el = $(id); if (el) el.textContent = formSummaryText(); } });
      name.addEventListener("change", () => { if (!name.value.trim()) name.value = x.name; });
      const tools = document.createElement("div");
      tools.className = "fe-tools";
      tools.append(
        btn("btn small", "▲", `Move ${x.name} earlier`, "up", () => moveSection(i, -1), { disabled: i === 0 }),
        btn("btn small", "▼", `Move ${x.name} later`, "down", () => moveSection(i, 1), { disabled: i === list.length - 1 }),
        btn("btn small", "⧉", `Duplicate ${x.name}`, "dup", () => dupSection(i), { disabled: list.length >= FORM_MAX_SECTIONS }),
        btn("btn small danger", fe.deleteArmed === i ? "Sure?" : "✕", fe.deleteArmed === i ? `Tap again to delete ${x.name}` : `Delete ${x.name}`, "del", () => deleteSection(i)),
      );
      head.append(num, name, tools);
      const grid = document.createElement("div");
      grid.className = "fe-grid";
      const field = (label, control) => { const l = document.createElement("div"); l.className = "fe-field"; const t = document.createElement("span"); t.className = "cc-label"; t.textContent = label; l.append(t, control); return l; };
      const num2 = (id, value, text, title, min, max, decimals, set) => btn("btn me-beats fe-num-btn", text, `${title} for ${x.name}: ${text}. Tap to type a number.`, id, () => openKeypad({ title: `${title}: ${x.name}`, value, min, max, decimals, unit: decimals ? "BPM" : "", anchor: li, onSet: set }));
      grid.append(
        field("Bars", num2("bars", x.bars, String(x.bars), "Bars", 1, FORM_MAX_BARS, 0, (v) => editSection(i, { bars: Math.round(v) }))),
        field("Tempo", num2("bpm", x.bpm, fmtBpm(x.bpm), "Tempo", 20, 300, 2, (v) => editSection(i, { bpm: v }))),
        field("Ramp to", num2("ramp", x.bpmEnd || x.bpm, x.bpmEnd ? fmtBpm(x.bpmEnd) : "—", "Ramp to tempo", 20, 300, 2, (v) => editSection(i, { bpmEnd: v }))),
      );
      const meter = document.createElement("select");
      meter.className = "fe-select"; meter.dataset.k = key("meter"); meter.disabled = locked; meter.setAttribute("aria-label", `Meter for ${x.name}`);
      for (const m of meterChoices(x.meterId)) { const o = document.createElement("option"); o.value = m.id; o.textContent = `${m.label}${m.note ? ` ${m.note}` : ""}`; o.selected = m.id === x.meterId; meter.append(o); }
      meter.addEventListener("change", () => editSection(i, { meterId: meter.value }));
      const sub = document.createElement("select");
      sub.className = "fe-select"; sub.dataset.k = key("sub"); sub.disabled = locked; sub.setAttribute("aria-label", `Subdivision for ${x.name}`);
      for (const n of SUBDIVISIONS) { const o = document.createElement("option"); o.value = String(n); o.textContent = n === 1 ? "Off" : `÷${n}`; o.selected = n === x.subdivision; sub.append(o); }
      sub.addEventListener("change", () => editSection(i, { subdivision: Number(sub.value) }));
      grid.append(field("Meter", meter), field("Subdivision", sub));
      if (x.bpmEnd) grid.append(field("", btn("btn small", "No ramp", `Remove the ramp from ${x.name}`, "noramp", () => editSection(i, { bpmEnd: null }))));
      li.append(head, grid);
      ol.append(li);
    });
    if (active) { const again = ol.querySelector(`[data-k="${active}"]`); if (again && !again.disabled) again.focus({ preventScroll: true }); }
  }
  function editSection(i, patch) {
    const x = settings.formSections[i];
    if (!x) return;
    settings.formSections[i] = cleanSections([{ ...x, ...patch }])[0] || x;
    saveStore(); renderSetup();
  }
  function moveSection(i, d) {
    const list = settings.formSections, j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    saveStore(); renderSetup();
  }
  function dupSection(i) {
    const list = settings.formSections;
    if (list.length >= FORM_MAX_SECTIONS) return;
    list.splice(i + 1, 0, { ...list[i] });
    saveStore(); renderSetup();
  }
  function deleteSection(i) {
    if (fe.deleteArmed !== i) {
      fe.deleteArmed = i;
      clearTimeout(fe.deleteTimer);
      fe.deleteTimer = setTimeout(() => { fe.deleteArmed = -1; renderFormEditor(); }, 3000);
      renderFormEditor();
      return;
    }
    fe.deleteArmed = -1;
    settings.formSections.splice(i, 1);
    if (!settings.formSections.length) settings.formOn = false;
    saveStore(); renderSetup();
  }
  $("fe-done").addEventListener("click", closeFormEditor);
  $("fe-on").addEventListener("change", (e) => { if (e.target.checked) formEnable(); else settings.formOn = false; saveStore(); renderSetup(); });
  $("fe-add").addEventListener("click", () => {
    const list = settings.formSections;
    list.push(newSection(list.length + 1, list.length ? { ...list[list.length - 1], bpmEnd: null } : undefined));
    saveStore(); renderSetup();
    const rows = $("fe-list").children; if (rows.length) rows[rows.length - 1].scrollIntoView({ block: "nearest" });
  });
  $("fe-from-setup").addEventListener("click", () => {
    settings.formSections.push(newSection(settings.formSections.length + 1));
    saveStore(); renderSetup();
    const rows = $("fe-list").children; if (rows.length) rows[rows.length - 1].scrollIntoView({ block: "nearest" });
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && fe.open && $("keypad").hidden) closeFormEditor(); });

  // Short confirmations (HIG › Feedback: confirm significant actions).
  let toastTimer = null;
  function showToast(text) {
    const el = $("hiccup");
    el.textContent = text;
    el.hidden = false;
    el.classList.remove("fading");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.classList.add("fading"); setTimeout(() => { el.hidden = true; el.classList.remove("fading"); }, 400); }, 2000);
  }

  // ---------- design concepts ----------
  function applyConcept() {
    document.documentElement.dataset.concept = settings.concept;
    saveStore();
  }
  // ---------- settings sheet ----------
  // Non-modal on purpose: it stops above the transport so Stop always works
  // while it's open (Docs/UX.md principle 4). Esc, Done or the backdrop close it.
  const TABS = ["click", "sound", "look", "ipad", "data", "test"];
  let lastFocus = null;
  function fitSheet() {
    const h = document.querySelector(".transport").offsetHeight;
    $("settings").style.bottom = `${h}px`;
    $("settings-scrim").style.bottom = `${h}px`;
  }
  function openSettings(tab) {
    lastFocus = document.activeElement;
    fitSheet();
    $("settings").hidden = false;
    $("settings-scrim").hidden = false;
    $("open-settings").setAttribute("aria-expanded", "true");
    selectTab(tab || settings.settingsTab || "click", false);
    if (typeof renderData === "function") renderData();
    $("settings-title").setAttribute("tabindex", "-1");
    $("settings-title").focus();
  }
  function closeSettings() {
    if ($("settings").hidden) return;
    $("settings").hidden = true;
    $("settings-scrim").hidden = true;
    $("open-settings").setAttribute("aria-expanded", "false");
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }
  function selectTab(name, focus = true) {
    for (const t of TABS) {
      const on = t === name;
      const tab = $(`tab-${t}`);
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      $(`pane-${t}`).hidden = !on;
      if (on && focus) tab.focus();
    }
    settings.settingsTab = name;
    if (name === "data" && typeof renderData === "function") renderData();
    $("settings").querySelector(".sheet-body").scrollTop = 0;
    saveStore();
  }
  $("open-settings").addEventListener("click", () => ($("settings").hidden ? openSettings() : closeSettings()));
  $("close-settings").addEventListener("click", closeSettings);
  $("settings-scrim").addEventListener("click", closeSettings);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("settings").hidden) { e.preventDefault(); closeSettings(); } });
  for (const t of TABS) {
    $(`tab-${t}`).addEventListener("click", () => selectTab(t));
    $(`tab-${t}`).addEventListener("keydown", (e) => {
      const i = TABS.indexOf(t);
      if (e.key === "ArrowRight") { e.preventDefault(); selectTab(TABS[(i + 1) % TABS.length]); }
      if (e.key === "ArrowLeft") { e.preventDefault(); selectTab(TABS[(i + TABS.length - 1) % TABS.length]); }
    });
  }
  window.addEventListener("resize", () => { if (!$("settings").hidden) fitSheet(); });


  // Tempo dial (concept B): drag up or right to speed up, 4 px per BPM.
  // The pointer sweeps 270° across 20–300 BPM. Arrow keys ±1, Page Up/Down ±5.
  const DIAL_SWEEP = 270;
  function buildDial() {
    const ns = "http://www.w3.org/2000/svg";
    const el = (name, attrs) => { const n = document.createElementNS(ns, name); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
    const svg = el("svg", { viewBox: "-60 -60 120 120", "aria-hidden": "true" });
    const defs = el("defs", {});
    const grad = el("radialGradient", { id: "dial-knob", cx: "45%", cy: "35%", r: "75%" });
    grad.append(el("stop", { offset: "0%", "stop-color": "#4a443b" }), el("stop", { offset: "100%", "stop-color": "#1f1c18" }));
    defs.append(grad);
    svg.append(defs);
    for (let i = 0; i <= 28; i++) {
      const bpm = 20 + i * 10;
      const a = ((-DIAL_SWEEP / 2 + (i / 28) * DIAL_SWEEP) - 90) * (Math.PI / 180);
      const major = bpm % 50 === 0 || bpm === 20;
      const r1 = major ? 46 : 48, r2 = 53;
      svg.append(el("line", { class: `tick${major ? " major" : ""}`, x1: r1 * Math.cos(a), y1: r1 * Math.sin(a), x2: r2 * Math.cos(a), y2: r2 * Math.sin(a) }));
      if (bpm === 20 || bpm === 100 || bpm === 200 || bpm === 300) {
        svg.append(Object.assign(el("text", { class: "tick-label", x: 60 * Math.cos(a), y: 60 * Math.sin(a) }), { textContent: String(bpm) }));
      }
    }
    svg.append(el("circle", { class: "knob", r: 40 }));
    for (const r of [34, 28]) svg.append(el("circle", { class: "grip", r }));
    const pointer = el("g", { id: "dial-pointer" });
    pointer.append(el("line", { class: "pointer", x1: 0, y1: -18, x2: 0, y2: -36 }));
    svg.append(pointer);
    $("dial").append(svg);
  }
  function renderDial(bpm) {
    const pointer = document.getElementById("dial-pointer");
    if (!pointer) return;
    const angle = -DIAL_SWEEP / 2 + ((bpm - T.TEMPO_MIN) / (T.TEMPO_MAX - T.TEMPO_MIN)) * DIAL_SWEEP;
    pointer.setAttribute("transform", `rotate(${angle.toFixed(2)})`);
    const dial = $("dial");
    dial.setAttribute("aria-valuenow", String(bpm));
    dial.setAttribute("aria-valuetext", `${fmtBpm(bpm)} BPM`);
  }
  (function wireDial() {
    const dial = $("dial");
    let drag = null;
    dial.addEventListener("pointerdown", (e) => {
      dial.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, start: Math.round(settings.bpm) };
    });
    dial.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const moved = (drag.y - e.clientY) + (e.clientX - drag.x);
      const next = drag.start + Math.trunc(moved / 4);
      if (next !== Math.round(settings.bpm) && !settings.tempoLock) setBpm(next);
    });
    for (const type of ["pointerup", "pointercancel"]) dial.addEventListener(type, () => { drag = null; });
    dial.addEventListener("keydown", (e) => {
      const step = settings.tempoLock ? undefined : { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 }[e.key];
      if (step) { e.preventDefault(); setBpm(Math.round(settings.bpm) + step); }
      if (e.key === "Home") { e.preventDefault(); setBpm(T.TEMPO_MIN); }
      if (e.key === "End") { e.preventDefault(); setBpm(T.TEMPO_MAX); }
    });
  })();

  // ---------- sound preview ----------
  // One count-in click, then a bar of 4/4 with eighths: strong, sub, normal, sub…
  // Plays only while stopped, from the tap that picked the sound.
  let previewSources = [];
  async function previewSound() {
    try {
      setAudioSession();
      ensureAudio();
      if (eng.ctx.state !== "running") await eng.ctx.resume();
      if (eng.ctx.state !== "running" || isRunning()) return;
      for (const src of previewSources) { try { src.stop(); } catch { /* done */ } }
      previewSources = [];
      const kit = kitBuffers(settings.sound);
      const beat = 0.5; // 120 BPM
      const t0 = eng.ctx.currentTime + 0.06;
      const steps = [["countIn", -beat * 1.5]];
      [L.downbeat, L.sub, L.normal, L.sub, L.normal, L.sub, L.normal, L.sub].forEach((lv, i) => steps.push([lv, i * beat / 2]));
      for (const [lv, offset] of steps) {
        const src = eng.ctx.createBufferSource();
        src.buffer = pickTake(kit, lv);
        src.connect(lv === L.sub ? eng.subGain : eng.bus.click.in);
        src.start(t0 + beat * 1.5 + offset);
        previewSources.push(src);
      }
    } catch (e) { log(`Preview failed: ${e.message}`, "warn"); }
  }
  $("preview-sound").addEventListener("click", () => { if (!isRunning()) previewSound(); });
  $("sub-volume").value = String(settings.subVolume);
  $("sub-volume-out").textContent = `${settings.subVolume}%`;
  $("sub-volume").addEventListener("input", (e) => {
    settings.subVolume = Number(e.target.value);
    $("sub-volume-out").textContent = `${settings.subVolume}%`;
    if (eng.subGain) eng.subGain.gain.setTargetAtTime(Math.pow(settings.subVolume / 100, 2), eng.ctx.currentTime, 0.015);
    saveStore();
  });



  // ---------- your sounds (imported recordings) ----------
  // A file from the Files app becomes a click sound: the same clean-up as the
  // built-in samples (onset first, tail trimmed, loudness matched), stored on
  // this device in IndexedDB. One file is the beat; an optional second file is
  // the accent (bar one and group accents). Subdivisions use the beat, quieter.
  const USER_SOUND_MAX_BYTES = 20 * 1024 * 1024;
  const USER_SOUND_MAX = 12;
  const USER_SOUND_MAX_SECONDS = 1.0;
  let soundDb = null;
  const memSounds = {};
  let userSoundTarget = "new"; // what the file picker is for: "new" or "accent"
  let userSoundDeleteArmed = null;
  function openSoundDb() {
    if (soundDb) return soundDb;
    soundDb = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error("no IndexedDB")); return; }
      const req = indexedDB.open("pocket-sounds", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("sounds");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    soundDb.catch(() => {});
    return soundDb;
  }
  async function soundStore(mode, fn) {
    const db = await openSoundDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("sounds", mode);
      const req = fn(tx.objectStore("sounds"));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
    });
  }
  async function soundAll() {
    try { return (await soundStore("readonly", (st) => st.getAll())) || []; } catch { return Object.values(memSounds); }
  }
  async function soundPut(rec) {
    try { await soundStore("readwrite", (st) => st.put(rec, rec.id)); return true; } catch { memSounds[rec.id] = rec; return false; }
  }
  async function soundDelete(id) {
    delete memSounds[id];
    try { await soundStore("readwrite", (st) => st.delete(id)); } catch { /* nothing stored */ }
  }

  /** Stored record → kit entry plus the takes `kitBuffers` builds voices from. */
  function useUserSound(rec) {
    const beat = { sr: rec.sr, data: rec.beat };
    const accent = rec.accent ? { sr: rec.sr, data: rec.accent } : beat;
    decodedSamples[rec.id] = { downbeat: [accent], group: [accent], normal: [beat], sub: [beat] };
    if (eng.buffers) delete eng.buffers[rec.id];
    const meta = { id: rec.id, label: rec.label, note: rec.accent ? "beat + accent" : "your recording", recorded: true, user: true, added: rec.added };
    userKits = userKits.filter((k) => k.id !== rec.id).concat(meta).sort((a, b) => a.added - b.added);
  }
  async function loadUserSounds() {
    for (const rec of await soundAll()) {
      if (rec && rec.beat && rec.sr) useUserSound(rec);
    }
    if (isUserSoundId(settings.sound) && !userKits.some((k) => k.id === settings.sound)) {
      log("A sound you added is no longer on this device; using Wood block.", "warn");
      settings.sound = "wood";
      saveStore();
    }
    rebuildBuffers();
    renderSetup();
    renderLcd();
  }

  /** Any audio file the browser can decode → mono samples. WAV also decodes without Web Audio. */
  async function decodeAudioFile(bytes) {
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (Offline) {
      try {
        const ctx = new Offline(1, 1, 48000);
        const buf = await new Promise((resolve, reject) => {
          const p = ctx.decodeAudioData(bytes.slice(0), resolve, reject);
          if (p && p.then) p.then(resolve, reject);
        });
        const data = new Float32Array(buf.length);
        for (let c = 0; c < buf.numberOfChannels; c++) {
          const ch = buf.getChannelData(c);
          for (let i = 0; i < ch.length; i++) data[i] += ch[i] / buf.numberOfChannels;
        }
        return { sr: buf.sampleRate, data };
      } catch { /* try the WAV reader */ }
    }
    return SND.decodeWav(new Uint8Array(bytes));
  }
  function userSoundStatus(text, isError = false) {
    const el = $("user-sound-status");
    el.textContent = text;
    el.classList.toggle("error", isError);
  }
  async function importUserSound(file) {
    if (file.size > USER_SOUND_MAX_BYTES) { userSoundStatus("That file is over 20 MB. Pick a short recording of a single hit."); return; }
    const target = userSoundTarget;
    const editing = target === "accent" ? userKits.find((k) => k.id === settings.sound) : null;
    if (target === "accent" && !editing) return;
    if (target === "new" && userKits.length >= USER_SOUND_MAX) { userSoundStatus(`You can keep ${USER_SOUND_MAX} sounds. Delete one to add another.`, true); return; }
    userSoundStatus("Reading the file…");
    let clip;
    try {
      const raw = await decodeAudioFile(await file.arrayBuffer());
      if (!raw.data.length) throw new Error("empty");
      clip = SND.prepareSample(raw, USER_SOUND_MAX_SECONDS);
      if (clip.rawPeak < 0.001) { userSoundStatus("That recording is silent. Pick a file with a clear hit.", true); return; }
      clip.sr = raw.sr;
    } catch {
      userSoundStatus("POCKET couldn't read that file. Use a WAV, AIFF, MP3 or M4A recording.", true);
      return;
    }
    const all = await soundAll();
    let rec;
    if (editing) {
      rec = all.find((r) => r.id === editing.id) || memSounds[editing.id];
      if (!rec) return;
      // Both takes share one sample rate; resample the accent if the files differ.
      rec = { ...rec, accent: clip.sr === rec.sr ? clip.y : resampleLinear(clip.y, clip.sr, rec.sr) };
    } else {
      const label = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 28) || "My sound";
      rec = { id: `user-${Date.now().toString(36)}`, label, sr: clip.sr, beat: clip.y, accent: null, added: Date.now() };
    }
    const saved = await soundPut(rec);
    useUserSound(rec);
    settings.sound = rec.id;
    rebuildBuffers();
    saveStore();
    renderSetup();
    renderLcd();
    const len = Math.round((clip.y.length / clip.sr) * 1000);
    userSoundStatus(`${editing ? `Accent added to ${rec.label}` : `Added ${rec.label}`} (${len} ms, starts on the hit).${saved ? "" : " This browser can't store it, so it lasts until you close POCKET."}`);
    log(`Sound added: ${rec.label}${editing ? " (accent)" : ""}, ${len} ms`);
    if (!isRunning()) previewSound();
  }
  function resampleLinear(data, from, to) {
    const n = Math.max(1, Math.round((data.length * to) / from));
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * from) / to, k = Math.floor(x), f = x - k;
      out[i] = (data[k] || 0) * (1 - f) + (data[k + 1] || 0) * f;
    }
    return out;
  }
  function renderUserSoundActions() {
    const mine = userKits.find((k) => k.id === settings.sound);
    $("user-sounds-empty").hidden = userKits.length > 0;
    $("user-sound-accent").hidden = !mine;
    $("user-sound-delete").hidden = !mine;
    if (mine) $("user-sound-accent").textContent = mine.note === "beat + accent" ? "Replace accent…" : "Add accent…";
    if (!mine || userSoundDeleteArmed !== mine.id) { $("user-sound-delete").textContent = "Delete"; userSoundDeleteArmed = null; }
  }
  $("user-sound-add").addEventListener("click", () => { userSoundTarget = "new"; $("user-sound-file").click(); });
  $("user-sound-accent").addEventListener("click", () => { userSoundTarget = "accent"; $("user-sound-file").click(); });
  $("user-sound-file").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (file) importUserSound(file);
  });
  $("user-sound-delete").addEventListener("click", async () => {
    const mine = userKits.find((k) => k.id === settings.sound);
    if (!mine) return;
    if (userSoundDeleteArmed !== mine.id) {
      userSoundDeleteArmed = mine.id;
      $("user-sound-delete").textContent = "Tap again to delete";
      setTimeout(() => { if (userSoundDeleteArmed === mine.id) { userSoundDeleteArmed = null; renderUserSoundActions(); } }, 3000);
      return;
    }
    userSoundDeleteArmed = null;
    await soundDelete(mine.id);
    userKits = userKits.filter((k) => k.id !== mine.id);
    delete decodedSamples[mine.id];
    settings.sound = "wood";
    rebuildBuffers();
    saveStore();
    renderSetup();
    renderLcd();
    userSoundStatus(`Deleted ${mine.label}. Songs that used it now play Wood block.`);
    log(`Sound deleted: ${mine.label}`);
  });
  loadUserSounds();

  // ---------- charts (plan §08: a PDF chart per song) ----------
  // Stored on this device in IndexedDB, keyed by the song's preset id. pdf.js
  // (src/vendor/pdfjs) is started the first time a chart is shown. Pages turn with
  // the buttons, a tap on the left or right third of the page, ←/→ or Page Up/Down
  // (what most Bluetooth page-turner pedals send).
  const chart = { tab: "notes", doc: null, docFor: null, page: 1, pages: 0, task: null, drawn: "", pageBySong: {}, fitWidth: false, removeArmed: null };
  const memCharts = {};
  let chartDb = null;
  function openChartDb() {
    if (chartDb) return chartDb;
    chartDb = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error("no IndexedDB")); return; }
      const req = indexedDB.open("pocket-charts", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("charts");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    chartDb.catch(() => {});
    return chartDb;
  }
  async function chartStore(mode, fn) {
    const db = await openChartDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("charts", mode);
      const req = fn(tx.objectStore("charts"));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
    });
  }
  async function chartGet(id) {
    try { return (await chartStore("readonly", (s) => s.get(id))) || null; } catch { return memCharts[id] || null; }
  }
  async function chartPut(id, rec) {
    try { await chartStore("readwrite", (s) => s.put(rec, id)); return true; } catch { memCharts[id] = rec; return false; }
  }
  async function chartDelete(id) {
    delete memCharts[id];
    try { await chartStore("readwrite", (s) => s.delete(id)); } catch { /* nothing stored */ }
    if (chart.docFor === id) closeChartDoc();
  }
  function closeChartDoc() {
    if (chart.task) { try { chart.task.cancel(); } catch { /* done */ } chart.task = null; }
    if (chart.doc) { try { chart.doc.destroy(); } catch { /* gone */ } }
    chart.doc = null; chart.docFor = null; chart.pages = 0; chart.drawn = "";
  }
  function pdfLib() {
    if (!window.pdfjsLib) {
      const s = document.createElement("script");
      s.textContent = $("pdfjs-src").textContent;
      document.head.append(s);
      if (!window.pdfjsLib) throw new Error("the PDF viewer did not load");
      const worker = new Blob([$("pdfjs-worker-src").textContent], { type: "text/javascript" });
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(worker);
    }
    return window.pdfjsLib;
  }
  async function openPdf(data) {
    const lib = pdfLib();
    try {
      return await lib.getDocument({ data: new Uint8Array(data.slice(0)), isEvalSupported: false }).promise;
    } catch (e) {
      // Some hosts block worker threads; pdf.js then runs on this thread if its
      // worker code is already loaded here.
      if (window.pdfjsWorker) throw e;
      const s = document.createElement("script");
      s.textContent = $("pdfjs-worker-src").textContent;
      document.head.append(s);
      log(`Chart viewer: running without a worker (${e.message})`, "warn");
      return lib.getDocument({ data: new Uint8Array(data.slice(0)), isEvalSupported: false }).promise;
    }
  }

  function selectNotesTab(tab) {
    chart.tab = tab;
    $("cc-tab-notes").setAttribute("aria-selected", String(tab === "notes"));
    $("cc-tab-chart").setAttribute("aria-selected", String(tab === "chart"));
    $("cc-notes-pane").hidden = tab !== "notes";
    $("cc-chart").hidden = tab !== "chart";
    $("cc-notes-panel").dataset.tab = tab;
    if (tab === "chart") showChart();
    else renderSetlist();
  }
  function chartMessage(text) {
    $("chart-empty").textContent = text;
    $("chart-empty").hidden = false;
    $("chart-canvas").hidden = true;
    $("chart-page").textContent = "–";
    $("chart-prev").disabled = $("chart-next").disabled = true;
  }
  let chartShowing = 0;
  async function showChart() {
    const ticket = ++chartShowing;
    const cur = currentPreset();
    $("chart-add").disabled = !cur;
    if (!cur) { closeChartDoc(); $("chart-remove").hidden = true; chartMessage("Save this setup as a song to add a chart."); $("cc-notes-state").textContent = "No song selected"; return; }
    if (chart.docFor !== cur.id) {
      closeChartDoc();
      const rec = await chartGet(cur.id);
      if (ticket !== chartShowing) return;
      $("chart-add").textContent = rec ? "Replace chart" : "Add chart (PDF)";
      $("chart-remove").hidden = !rec;
      if (!rec) { chartMessage("No chart for this song yet. Add a PDF."); $("cc-notes-state").textContent = `${cur.name} · no chart`; return; }
      chartMessage("Opening chart…");
      try {
        const doc = await openPdf(rec.data);
        if (ticket !== chartShowing) { doc.destroy(); return; }
        chart.doc = doc; chart.docFor = cur.id; chart.pages = doc.numPages; chart.name = rec.name;
        chart.page = Math.min(chart.pageBySong[cur.id] || 1, chart.pages);
      } catch (e) {
        chartMessage(`This PDF could not be opened (${e.message}). Try exporting it again.`);
        log(`Chart failed to open: ${e.message}`, "warn");
        return;
      }
    }
    $("cc-notes-state").textContent = `${cur.name} · ${chart.name}`;
    await drawChartPage();
  }
  async function drawChartPage() {
    if (!chart.doc) return;
    const view = $("chart-view"), canvas = $("chart-canvas");
    const key = `${chart.docFor}:${chart.page}:${view.clientWidth}x${view.clientHeight}:${chart.fitWidth}`;
    $("chart-page").textContent = `Page ${chart.page} of ${chart.pages}`;
    $("chart-prev").disabled = chart.page <= 1;
    $("chart-next").disabled = chart.page >= chart.pages;
    if (key === chart.drawn) return;
    if (chart.task) { try { chart.task.cancel(); } catch { /* done */ } }
    const page = await chart.doc.getPage(chart.page);
    const base = page.getViewport({ scale: 1 });
    const w = Math.max(100, view.clientWidth - 16), h = Math.max(100, view.clientHeight - 16);
    const scale = chart.fitWidth ? w / base.width : Math.min(w / base.width, h / base.height);
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const vp = page.getViewport({ scale: scale * dpr });
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    canvas.style.width = `${Math.floor(vp.width / dpr)}px`;
    canvas.style.height = `${Math.floor(vp.height / dpr)}px`;
    chart.task = page.render({ canvasContext: canvas.getContext("2d"), viewport: vp });
    try {
      await chart.task.promise;
      chart.drawn = key;
      canvas.hidden = false;
      $("chart-empty").hidden = true;
      view.scrollTop = 0;
    } catch (e) {
      if (e && e.name !== "RenderingCancelledException") log(`Chart page failed: ${e.message}`, "warn");
    } finally { chart.task = null; }
  }
  function turnChartPage(dir) {
    if (!chart.doc) return;
    const next = Math.min(chart.pages, Math.max(1, chart.page + dir));
    if (next === chart.page) return;
    chart.page = next;
    chart.pageBySong[chart.docFor] = next;
    drawChartPage();
  }

  $("cc-tab-notes").addEventListener("click", () => selectNotesTab("notes"));
  $("cc-tab-chart").addEventListener("click", () => selectNotesTab("chart"));
  for (const id of ["cc-tab-notes", "cc-tab-chart"]) {
    $(id).addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const other = id === "cc-tab-notes" ? "cc-tab-chart" : "cc-tab-notes";
      $(other).focus(); $(other).click();
    });
  }
  $("chart-prev").addEventListener("click", () => turnChartPage(-1));
  $("chart-next").addEventListener("click", () => turnChartPage(1));
  $("chart-fit").addEventListener("click", () => {
    chart.fitWidth = !chart.fitWidth;
    $("chart-fit").setAttribute("aria-pressed", String(chart.fitWidth));
    drawChartPage();
  });
  $("chart-view").addEventListener("click", (e) => {
    if (!chart.doc) return;
    const r = $("chart-view").getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    if (x < 1 / 3) turnChartPage(-1);
    else if (x > 2 / 3) turnChartPage(1);
  });
  document.addEventListener("keydown", (e) => {
    if (chart.tab !== "chart" || !chart.doc || settings.layout !== "dense" || keypad.open) return;
    if (e.target.closest("input, textarea, select, [role=slider], [role=tab]") || !$("settings").hidden) return;
    const dir = { PageDown: 1, PageUp: -1, ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (dir) { e.preventDefault(); turnChartPage(dir); }
  });
  $("chart-add").addEventListener("click", () => { if (currentPreset()) $("chart-file").click(); });
  $("chart-file").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    const cur = currentPreset();
    if (!file || !cur) return;
    if (file.size > 40 * 1024 * 1024) { showToast("That PDF is over 40 MB. Export a smaller copy and try again."); return; }
    const data = await file.arrayBuffer();
    const head = new TextDecoder().decode(new Uint8Array(data.slice(0, 1024)));
    if (!head.includes("%PDF")) { showToast("That file isn't a PDF."); return; }
    const saved = await chartPut(cur.id, { name: file.name.replace(/\.pdf$/i, ""), data, added: new Date().toISOString(), size: file.size });
    log(`Chart added to ${cur.name}: ${file.name}${saved ? "" : " (kept until reload: this browser blocks storage)"}`, saved ? "" : "warn");
    chart.pageBySong[cur.id] = 1;
    closeChartDoc();
    showChart();
  });
  $("chart-remove").addEventListener("click", () => {
    const cur = currentPreset();
    if (!cur) return;
    if (chart.removeArmed !== cur.id) {
      chart.removeArmed = cur.id;
      $("chart-remove").textContent = "Tap again to remove";
      setTimeout(() => { if (chart.removeArmed === cur.id) { chart.removeArmed = null; $("chart-remove").textContent = "Remove"; } }, 3000);
      return;
    }
    chart.removeArmed = null;
    $("chart-remove").textContent = "Remove";
    chartDelete(cur.id).then(() => { log(`Chart removed from ${cur.name}`); showChart(); });
  });
  let chartResize = null;
  window.addEventListener("resize", () => { clearTimeout(chartResize); chartResize = setTimeout(() => { if (chart.tab === "chart") drawChartPage(); }, 150); });

  // ---------- grooves (plan §08, M3) ----------
  // A groove is a short drum pattern on a 16th grid (two steps per eighth in /8
  // meters). It plays with the click on the same clock and follows its tempo,
  // meter changes, swing and gap bars (timing.js grooveEventsIn); it is silent
  // in the count-in. Lanes are strings: "." rest, "g" ghost, "x" hit, "X" accent.
  // Recorded voices: web/samples/drums (VCSL, CC0). See Docs/DESIGN.md › Grooves.
  function makeBus() {
    const ctx = eng.ctx;
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (pan) { gain.connect(pan); pan.connect(eng.master); } else gain.connect(eng.master);
    return { in: gain, gain, pan };
  }
  const mixGain = (m) => (m.m ? 0 : Math.pow(m.v / 80, 2));
  function applyMix(instant = false) {
    if (!eng.bus) return;
    const now = eng.ctx.currentTime;
    for (const ch of CHANNELS) {
      const m = settings.mix[ch.id], bus = eng.bus[ch.id];
      if (instant) { bus.gain.gain.value = mixGain(m); if (bus.pan) bus.pan.pan.value = m.p / 50; continue; }
      bus.gain.gain.setTargetAtTime(mixGain(m), now, 0.015);
      if (bus.pan) bus.pan.pan.setTargetAtTime(m.p / 50, now, 0.015);
    }
  }

  const DRUM_LEVEL_GAIN = { 1: 0.45, 2: 1, 3: 1.35 };
  const DRUM_LEVELS = { 1: "ghost", 2: "normal", 3: "accent" };
  function drumBuffers() {
    if (eng.drums) return eng.drums;
    const ctx = eng.ctx;
    eng.drums = {};
    for (const v of DRUM_VOICES) {
      eng.drums[v.id] = {};
      for (const [n, name] of Object.entries(DRUM_LEVELS)) {
        eng.drums[v.id][n] = (v.levels[name] || v.levels.normal).map((b64) => {
          const w = SND.decodeWav(SND.fromBase64(b64));
          const b = ctx.createBuffer(1, w.data.length, w.sr);
          const out = b.getChannelData(0), g = DRUM_LEVEL_GAIN[n];
          for (let i = 0; i < w.data.length; i++) out[i] = w.data[i] * g;
          return b;
        });
      }
    }
    return eng.drums;
  }
  const drumTurns = {};
  // The kick lane plays either voice: a synthesized kit kick (default) or the
  // recorded concert bass drum.
  const KICK_VOICES = [{ id: "kickkit", label: "Kit", note: "synthesized" }, { id: "kick", label: "Concert", note: "recorded" }];
  const voiceFor = (lane) => (lane === "kick" ? settings.kickVoice : lane);
  function drumTake(lane, level) {
    const voice = voiceFor(lane);
    const takes = (drumBuffers()[voice] || drumBuffers()[lane])[level];
    const key = voice + level;
    drumTurns[key] = ((drumTurns[key] || 0) + 1) % takes.length;
    return takes[drumTurns[key]];
  }
  /** One drum hit. Closed hat (or the next open hat) chokes a ringing open hat. */
  function playDrum(lane, level, time) {
    const ctx = eng.ctx;
    const src = ctx.createBufferSource();
    src.buffer = drumTake(lane, level);
    let dest = eng.bus[LANE_BUS[lane]].in;
    if ((lane === "hat" || lane === "open") && eng.openHat && time > eng.openHat.time) {
      eng.openHat.gain.gain.setTargetAtTime(0, time, 0.012);
      eng.openHat = null;
    }
    if (lane === "open") {
      const g = ctx.createGain();
      g.connect(dest);
      dest = g;
      eng.openHat = { gain: g, time };
    }
    src.connect(dest);
    src.start(time);
    eng.sources.add(src);
    src.onended = () => eng.sources.delete(src);
  }

  const grooveSounds = () => settings.grooveOn && settings.workspace !== "practice" && !rt.active && DRUM_VOICES.length > 0;
  function scheduleGroove(from, to) {
    for (const h of eng.plan.grooveEventsIn(from, to, compiledGroove())) {
      if (h.lane === "_step") { eng.grooveVisual.push({ time: h.time, step: h.step }); continue; }
      playDrum(h.lane, h.level, h.time);
    }
  }

  const LANES = [
    { id: "kick", label: "Kick" }, { id: "snare", label: "Snare" }, { id: "hat", label: "Hi-hat" },
    { id: "open", label: "Open hat" }, { id: "shaker", label: "Shaker" }, { id: "tamb", label: "Tambourine" },
  ];
  const LANE_BUS = { kick: "kick", snare: "snare", hat: "hat", open: "hat", shaker: "shaker", tamb: "tamb" };
  const STARTER_GROOVES = [
    { id: "g-rock8", name: "Rock eighths", meterId: "4/4", note: "Backbeat on 2 and 4, eighth-note hat.",
      lanes: { kick: "X.......X.x.....", snare: "....X.......X...", hat: "X.x.x.x.X.x.x.x." } },
    { id: "g-rock16", name: "Rock sixteenths", meterId: "4/4", note: "Sixteenth hat with soft in-betweens.",
      lanes: { kick: "X.....x.X.x.....", snare: "....X.......X...", hat: "XgxgXgxgXgxgXgxg" } },
    { id: "g-half", name: "Half-time", meterId: "4/4", note: "Snare on 3 only.",
      lanes: { kick: "X.........X.....", snare: "........X.......", hat: "x.x.x.x.x.x.x.x." } },
    { id: "g-funk", name: "Funk sixteenths", meterId: "4/4", note: "Syncopated kick, ghost notes on snare.",
      lanes: { kick: "X..x..x...X..x..", snare: "....X..g.g..X..g", hat: "xgxgxgxgxgxgxgxg" } },
    { id: "g-four", name: "Four on the floor", meterId: "4/4", note: "Kick every beat, open hat on the offbeats.",
      lanes: { kick: "X...X...X...X...", snare: "....x.......x...", open: "..x...x...x...x.", shaker: "xgxgxgxgxgxgxgxg" } },
    { id: "g-shuffle", name: "Shuffle", meterId: "4/4", swing: 67, note: "Swung eighths (sets swing to triplet).",
      lanes: { kick: "X.......X.x.....", snare: "....X.......X...", hat: "X.x.X.x.X.x.X.x." } },
    { id: "g-bossa", name: "Bossa feel", meterId: "4/4", note: "Kick in pairs, cross-stick pattern, shaker.",
      lanes: { kick: "X..xX..xX..xX..x", snare: "g..g..g...g..g..", shaker: "xgxgxgxgxgxgxgxg" } },
    { id: "g-hand", name: "Shaker and tambourine", meterId: "4/4", note: "Hand percussion only, no kit.",
      lanes: { shaker: "XgxgXgxgXgxgXgxg", tamb: "....X.......X..." } },
    { id: "g-waltz", name: "Waltz", meterId: "3/4", note: "Kick on 1, snare on 2 and 3.",
      lanes: { kick: "X...........", snare: "....x...x...", hat: "x.x.x.x.x.x." } },
    { id: "g-54", name: "Five (3+2)", meterId: "5/4", note: "Kick on 1 and 4, snare on 3 and 5.",
      lanes: { kick: "X...........X.......", snare: "........X.......X...", hat: "x.x.x.x.x.x.x.x.x.x." } },
    { id: "g-68", name: "Six-eight", meterId: "6/8", note: "Two big beats, eighth-note hat.",
      lanes: { kick: "X.........x.", snare: "......X.....", hat: "X.x.x.X.x.x." } },
    { id: "g-78", name: "Seven (2+2+3)", meterId: "7/8a", note: "Kick on the groups, snare on the second.",
      lanes: { kick: "X.......X.....", snare: "....X.....x...", hat: "X.x.X.x.X.x.x." } },
    { id: "g-128", name: "12/8 blues", meterId: "12/8", note: "Slow four, three eighths per beat.",
      lanes: { kick: "X.........x.X...........", snare: "......X...........X.....", hat: "X.x.x.X.x.x.X.x.x.X.x.x." } },
  ];
  const CHANNELS = [
    { id: "click", label: "Click" }, { id: "kick", label: "Kick" }, { id: "snare", label: "Snare" },
    { id: "hat", label: "Hats" }, { id: "shaker", label: "Shaker" }, { id: "tamb", label: "Tamb" },
    { id: "poly", label: "Cross" },
  ];
  const MIX_DEFAULTS = {
    click: { v: 80, p: 0, m: false }, kick: { v: 80, p: 0, m: false }, snare: { v: 72, p: 0, m: false },
    hat: { v: 58, p: 15, m: false }, shaker: { v: 52, p: -30, m: false }, tamb: { v: 52, p: 30, m: false },
    poly: { v: 66, p: 35, m: false },
  };
  const defaultMix = () => JSON.parse(JSON.stringify(MIX_DEFAULTS));
  function cleanMix(m) {
    const out = defaultMix();
    if (m && typeof m === "object") for (const ch of CHANNELS) {
      const x = m[ch.id];
      if (!x) continue;
      if (Number.isFinite(x.v)) out[ch.id].v = Math.min(100, Math.max(0, Math.round(x.v)));
      if (Number.isFinite(x.p)) out[ch.id].p = Math.min(50, Math.max(-50, Math.round(x.p)));
      out[ch.id].m = x.m === true;
    }
    return out;
  }
  const DRUM_VOICES = window.POCKET_DRUM_VOICES || [];
  const userGrooves = Array.isArray(stored.userGrooves) ? stored.userGrooves.filter((g) => g && g.id && g.lanes && findMeter(g.meterId)) : [];
  const allGrooves = () => STARTER_GROOVES.concat(userGrooves);
  settings.grooveOn = stored.grooveOn === true;
  settings.grooveId = allGrooves().some((g) => g.id === stored.grooveId) ? stored.grooveId : STARTER_GROOVES[0].id;
  settings.grooveLanes = stored.grooveLanes && typeof stored.grooveLanes === "object" ? stored.grooveLanes : null;
  settings.mix = cleanMix(stored.mix);
  settings.kickVoice = KICK_VOICES.some((k) => k.id === stored.kickVoice) && DRUM_VOICES.some((v) => v.id === stored.kickVoice) ? stored.kickVoice
    : DRUM_VOICES.some((v) => v.id === "kickkit") ? "kickkit" : "kick";

  const grooveDef = () => allGrooves().find((g) => g.id === settings.grooveId) || STARTER_GROOVES[0];
  const grooveMeter = (g) => findMeter(g.meterId) || METERS[0];
  const grooveStepsPerUnit = (g) => (grooveMeter(g).den <= 4 ? 4 : 2);
  const grooveSteps = (g) => grooveMeter(g).num * grooveStepsPerUnit(g);
  const LEVEL_CHARS = ".gxX";
  /** Lane string → exactly `n` steps (pads with rests, cuts extra). */
  const fitLane = (str, n) => (String(str || "").replace(/[^.gxX]/g, ".") + ".".repeat(n)).slice(0, n);
  function workingLanes() {
    const g = grooveDef(), n = grooveSteps(g), src = settings.grooveLanes || g.lanes;
    return Object.fromEntries(LANES.map((l) => [l.id, fitLane(src[l.id], n)]));
  }
  const grooveEdited = () => !!settings.grooveLanes && JSON.stringify(workingLanes()) !== JSON.stringify(Object.fromEntries(LANES.map((l) => [l.id, fitLane(grooveDef().lanes[l.id], grooveSteps(grooveDef()))])));
  let grooveCache = { key: null, value: null };
  function compiledGroove() {
    const g = grooveDef(), lanes = workingLanes(), key = g.id + JSON.stringify(lanes);
    if (grooveCache.key !== key) {
      const arrays = Object.fromEntries(Object.entries(lanes).map(([id, str]) => [id, [...str].map((c) => LEVEL_CHARS.indexOf(c))]));
      arrays._step = Array(grooveSteps(g)).fill(1); // playhead only, never sounds
      grooveCache = { key, value: { stepsPerUnit: grooveStepsPerUnit(g), lanes: arrays } };
    }
    return grooveCache.value;
  }

  function selectGroove(g) {
    settings.grooveId = g.id;
    settings.grooveLanes = null;
    let changed = false;
    if (g.meterId !== settings.meterId) {
      settings.meterId = g.meterId;
      settings.accents = null;
      changed = true;
    }
    const swing = g.swing || 50;
    if (swing !== settings.swing) { settings.swing = swing; changed = true; }
    if (!settings.grooveOn) settings.grooveOn = true;
    if (changed) { renderTempo(); queueChange("pattern"); renderBeats(); }
    log(`Groove: ${g.name} (${grooveMeter(g).label || grooveMeter(g).id})`);
    if (!isRunning()) previewGroove();
  }

  let grooveCells = [], grooveShown = -1;
  function showGrooveStep(step) {
    if (step === grooveShown) return;
    for (const c of grooveCells[grooveShown] || []) c.classList.remove("now");
    for (const c of grooveCells[step] || []) c.classList.add("now");
    grooveShown = step;
  }
  function clearGrooveStep() { showGrooveStep(-1); eng.grooveVisual = []; }

  function renderGroove() {
    if (!$("groove-panel")) return;
    const on = settings.grooveOn === true;
    const power = $("groove-on");
    power.setAttribute("aria-pressed", String(on));
    power.textContent = on ? "Groove on" : "Groove off";
    $("groove-panel").dataset.on = String(on);
    const g = grooveDef();
    renderChips($("groove-chips"), allGrooves().map((x) => ({ ...x, label: x.name, note: grooveMeter(x).label || grooveMeter(x).id })), (x) => x.id === settings.grooveId, selectGroove);
    const meter = grooveMeter(g);
    const mismatch = meter.id !== settings.meterId;
    $("groove-note").textContent = (g.note || "Your groove.") + (mismatch ? ` Written in ${meter.label || meter.id}; it repeats inside the current bar.` : "");
    $("groove-edited").hidden = !grooveEdited();
    $("groove-revert").disabled = !grooveEdited();
    $("groove-delete").hidden = !userGrooves.some((x) => x.id === g.id);
    $("groove-update").hidden = !userGrooves.some((x) => x.id === g.id);
    $("groove-update").disabled = !grooveEdited();
    renderChips($("kick-voice-chips"), KICK_VOICES.filter((k) => DRUM_VOICES.some((v) => v.id === k.id)), (k) => k.id === settings.kickVoice, (k) => {
      settings.kickVoice = k.id;
      log(`Kick sound: ${k.label}`);
      if (!isRunning()) previewHit("kick", 3);
    });
    renderGrooveGrid();
    renderMixer();
  }

  function renderGrooveGrid() {
    const g = grooveDef(), lanes = workingLanes(), n = grooveSteps(g), per = grooveStepsPerUnit(g);
    const meter = grooveMeter(g);
    const beatEvery = meter.den >= 8 && meter.num % 3 === 0 && meter.num > 3 ? per * 3 : per;
    const grid = $("groove-grid");
    grid.textContent = "";
    grid.style.setProperty("--steps", n);
    grooveCells = Array.from({ length: n }, () => []);
    grooveShown = -1;
    const head = document.createElement("div");
    head.className = "groove-row groove-count";
    head.setAttribute("aria-hidden", "true");
    head.append(document.createElement("span"));
    for (let j = 0; j < n; j++) {
      const s = document.createElement("span");
      s.textContent = j % beatEvery === 0 ? String(j / beatEvery + 1) : j % per === 0 ? "·" : "";
      grooveCells[j].push(s);
      head.append(s);
    }
    grid.append(head);
    for (const lane of LANES) {
      const row = document.createElement("div");
      row.className = "groove-row";
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", lane.label);
      const name = document.createElement("button");
      name.type = "button";
      name.className = "groove-lane";
      name.textContent = lane.label;
      name.setAttribute("aria-label", `Hear ${lane.label}`);
      name.addEventListener("click", () => previewHit(lane.id, 3));
      row.append(name);
      [...lanes[lane.id]].forEach((c, j) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "groove-cell" + (j % beatEvery === 0 ? " g-beat" : j % per === 0 ? " g-unit" : "");
        const lv = LEVEL_CHARS.indexOf(c);
        b.dataset.level = String(lv);
        const where = beatEvery > 1 ? `beat ${Math.floor(j / beatEvery) + 1}, step ${(j % beatEvery) + 1}` : `beat ${j + 1}`;
        b.setAttribute("aria-label", `${lane.label}, ${where}: ${["rest", "ghost", "hit", "accent"][lv]}`);
        b.addEventListener("click", () => cycleCell(lane.id, j));
        grooveCells[j].push(b);
        row.append(b);
      });
      grid.append(row);
    }
  }
  /** Tap a step: rest → hit → accent → ghost → rest. Plays from the next scheduled step. */
  function cycleCell(laneId, j) {
    const lanes = workingLanes();
    const order = ".xXg";
    const next = order[(order.indexOf(lanes[laneId][j]) + 1) % order.length];
    lanes[laneId] = lanes[laneId].slice(0, j) + next + lanes[laneId].slice(j + 1);
    settings.grooveLanes = lanes;
    if (next !== "." && !isRunning()) previewHit(laneId, LEVEL_CHARS.indexOf(next));
    saveStore();
    renderGroove();
  }

  let previewDrums = [];
  async function previewHit(lane, level) {
    if (isRunning()) return;
    try {
      ensureAudio();
      if (eng.ctx.state !== "running") await eng.ctx.resume();
      playDrum(lane, level, eng.ctx.currentTime + 0.03);
    } catch (e) { log(`Preview failed: ${e.message}`, "warn"); }
  }
  /** One bar of the groove at the current tempo, without the click. */
  async function previewGroove() {
    try {
      ensureAudio();
      if (eng.ctx.state !== "running") await eng.ctx.resume();
      if (isRunning()) return;
      for (const s of previewDrums) { try { s.stop(); } catch { /* done */ } }
      const t0 = eng.ctx.currentTime + 0.05;
      const plan = T.PlaybackPlan.click({ pattern: currentPattern(), tempo: currentTempo(), startTime: t0 });
      const end = plan.startTimeOfBar(1);
      const before = new Set(eng.sources);
      for (const h of plan.grooveEventsIn(t0, end, compiledGroove())) if (h.lane !== "_step") playDrum(h.lane, h.level, h.time);
      previewDrums = [...eng.sources].filter((s) => !before.has(s));
    } catch (e) { log(`Preview failed: ${e.message}`, "warn"); }
  }

  function renderMixer() {
    const el = $("mixer");
    if (el.dataset.built !== "1") {
      el.textContent = "";
      for (const ch of CHANNELS) {
        const strip = document.createElement("div");
        strip.className = "strip";
        strip.dataset.ch = ch.id;
        strip.innerHTML = `<span class="strip-name"></span>
          <button type="button" class="cc-toggle strip-mute" aria-pressed="false">Mute</button>
          <label class="strip-row"><span class="cc-label">Vol</span><input type="range" min="0" max="100" step="1" class="strip-vol"><output class="strip-out"></output></label>
          <label class="strip-row"><span class="cc-label">Pan</span><input type="range" min="-50" max="50" step="5" class="strip-pan"><output class="strip-pan-out"></output></label>`;
        strip.querySelector(".strip-name").textContent = ch.label;
        strip.querySelector(".strip-mute").setAttribute("aria-label", `Mute ${ch.label}`);
        strip.querySelector(".strip-vol").setAttribute("aria-label", `${ch.label} volume`);
        strip.querySelector(".strip-pan").setAttribute("aria-label", `${ch.label} pan`);
        const update = (patch) => {
          settings.mix = { ...settings.mix, [ch.id]: { ...settings.mix[ch.id], ...patch } };
          applyMix();
          renderMixer();
          saveStore();
        };
        strip.querySelector(".strip-mute").addEventListener("click", () => update({ m: !settings.mix[ch.id].m }));
        strip.querySelector(".strip-vol").addEventListener("input", (e) => update({ v: Number(e.target.value) }));
        strip.querySelector(".strip-pan").addEventListener("input", (e) => update({ p: Number(e.target.value) }));
        strip.querySelector(".strip-pan").addEventListener("dblclick", () => update({ p: 0 }));
        el.append(strip);
      }
      el.dataset.built = "1";
    }
    for (const strip of el.children) {
      const m = settings.mix[strip.dataset.ch];
      strip.dataset.muted = String(m.m);
      strip.querySelector(".strip-mute").setAttribute("aria-pressed", String(m.m));
      const vol = strip.querySelector(".strip-vol"), pan = strip.querySelector(".strip-pan");
      if (Number(vol.value) !== m.v) vol.value = String(m.v);
      if (Number(pan.value) !== m.p) pan.value = String(m.p);
      strip.querySelector(".strip-out").textContent = String(m.v);
      strip.querySelector(".strip-pan-out").textContent = m.p === 0 ? "C" : m.p < 0 ? `L${-m.p * 2}` : `R${m.p * 2}`;
      pan.setAttribute("aria-valuetext", m.p === 0 ? "Centre" : `${Math.abs(m.p * 2)}% ${m.p < 0 ? "left" : "right"}`);
      vol.setAttribute("aria-valuetext", m.m ? `${m.v}, muted` : String(m.v));
    }
  }

  $("groove-on").addEventListener("click", () => {
    settings.grooveOn = !settings.grooveOn;
    log(`Groove ${settings.grooveOn ? "on" : "off"}: ${grooveDef().name}`);
    if (!settings.grooveOn) clearGrooveStep();
    renderSetup();
    saveStore();
  });
  $("groove-preview").addEventListener("click", () => { if (!isRunning()) previewGroove(); });
  $("groove-clear").addEventListener("click", () => {
    const n = grooveSteps(grooveDef());
    settings.grooveLanes = Object.fromEntries(LANES.map((l) => [l.id, ".".repeat(n)]));
    saveStore(); renderGroove();
  });
  $("groove-revert").addEventListener("click", () => { settings.grooveLanes = null; saveStore(); renderGroove(); });
  $("groove-update").addEventListener("click", () => {
    const g = userGrooves.find((x) => x.id === settings.grooveId);
    if (!g) return;
    g.lanes = workingLanes();
    settings.grooveLanes = null;
    log(`Groove updated: ${g.name}`);
    saveStore(); renderGroove();
  });
  $("groove-delete").addEventListener("click", () => {
    const i = userGrooves.findIndex((x) => x.id === settings.grooveId);
    if (i < 0) return;
    const [g] = userGrooves.splice(i, 1);
    settings.grooveId = STARTER_GROOVES[0].id;
    settings.grooveLanes = null;
    log(`Groove deleted: ${g.name}`);
    saveStore(); renderGroove();
  });
  $("groove-save").addEventListener("click", () => {
    $("groove-name-form").hidden = false;
    $("groove-save").hidden = true;
    const input = $("groove-name");
    input.value = grooveEdited() ? `${grooveDef().name} (mine)` : `My groove ${userGrooves.length + 1}`;
    input.focus(); input.select();
  });
  $("groove-name-cancel").addEventListener("click", () => { $("groove-name-form").hidden = true; $("groove-save").hidden = false; });
  $("groove-name-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("groove-name").value.trim().slice(0, 40);
    if (!name) return;
    const base = grooveDef();
    const g = { id: `ug-${Date.now().toString(36)}`, name, meterId: base.meterId, note: "Your groove.", lanes: workingLanes() };
    if (base.swing) g.swing = base.swing;
    userGrooves.push(g);
    settings.grooveId = g.id;
    settings.grooveLanes = null;
    $("groove-name-form").hidden = true;
    $("groove-save").hidden = false;
    log(`Groove saved: ${name}`);
    saveStore(); renderGroove();
  });
  $("mixer-reset").addEventListener("click", () => { settings.mix = defaultMix(); applyMix(); renderMixer(); saveStore(); });
  $("rail-groove").addEventListener("click", () => $("groove-panel").scrollIntoView({ behavior: "smooth", block: "start" }));

  // ---------- backup and restore (D-049) ----------
  // Everything lives in this browser's storage, which the browser may clear. A backup is one
  // JSON file: the saved state (songs, settings, routines, grooves, meters, history) and,
  // if asked, the charts and your own sounds. Restore either replaces everything or adds
  // what this device is missing.
  const BACKUP_APP = "pocket-webtest";
  const BACKUP_VERSION = 1;
  const bytesToBase64 = (bytes) => {
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };
  const floatsToBase64 = (f) => (f ? bytesToBase64(new Uint8Array(f.buffer, f.byteOffset, f.byteLength)) : null);
  const base64ToFloats = (b64) => { const u = SND.fromBase64(b64); return new Float32Array(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength)); };
  const fmtBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

  async function chartsAll() {
    try {
      const keys = await chartStore("readonly", (st) => st.getAllKeys());
      const values = await chartStore("readonly", (st) => st.getAll());
      return keys.map((id, i) => ({ id, rec: values[i] })).filter((x) => x.rec && x.rec.data);
    } catch { return Object.entries(memCharts).map(([id, rec]) => ({ id, rec })); }
  }
  async function backupFilesSize() {
    const [charts, sounds] = await Promise.all([chartsAll(), soundAll()]);
    const bytes = charts.reduce((a, c) => a + (c.rec.data.byteLength || 0), 0) + sounds.reduce((a, r) => a + ((r.beat ? r.beat.byteLength : 0) + (r.accent ? r.accent.byteLength : 0)), 0);
    return { charts: charts.length, sounds: sounds.length, bytes };
  }
  async function buildBackup(includeFiles) {
    storeLocked = false;
    settings.lastBackup = new Date().toISOString();
    saveStore();
    const out = { app: BACKUP_APP, version: BACKUP_VERSION, exportedAt: settings.lastBackup, store: loadStore() };
    if (includeFiles) {
      out.sounds = (await soundAll()).filter((r) => r && r.beat && r.sr).map((r) => ({ id: r.id, label: r.label, sr: r.sr, added: r.added, beat: floatsToBase64(r.beat), accent: floatsToBase64(r.accent) }));
      out.charts = (await chartsAll()).map(({ id, rec }) => ({ id, name: rec.name, added: rec.added, size: rec.size, data: bytesToBase64(new Uint8Array(rec.data)) }));
    }
    return out;
  }
  const backupName = () => `pocket-backup-${new Date().toISOString().slice(0, 10)}.json`;
  async function downloadText(text, name) {
    // The claude.ai artifact viewer ignores plain download links; it offers its own save instead.
    let viewerSave = null;
    try { viewerSave = window.claude && typeof window.claude.use === "function" ? await window.claude.use("downloads") : null; } catch { viewerSave = null; }
    if (viewerSave) {
      try { await viewerSave.save({ filename: name, data: text }); return; }
      catch (e) { if (e && e.code === "declined") throw e; /* anything else: try an ordinary download */ }
    }
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async function makeBackup(share) {
    const status = $("backup-status");
    status.classList.remove("error");
    status.textContent = "Preparing the backup…";
    try {
      const text = JSON.stringify(await buildBackup($("backup-files").checked));
      const name = backupName();
      if (share) {
        const file = new File([text], name, { type: "application/json" });
        if (!(navigator.canShare && navigator.canShare({ files: [file] }))) throw new Error("This browser can't share files.");
        await navigator.share({ files: [file], title: "POCKET backup" });
      } else await downloadText(text, name);
      status.textContent = `${share ? "Shared" : "Saved"} ${name} (${fmtBytes(text.length)}).`;
      log(`Backup ${share ? "shared" : "saved"}: ${name}, ${fmtBytes(text.length)}`);
      renderData();
    } catch (e) {
      if (e && e.name === "AbortError") { status.textContent = ""; return; } // closed the share sheet
      if (e && e.code === "declined") { status.textContent = "Not saved. You chose not to save the file."; return; }
      status.classList.add("error");
      status.textContent = "POCKET couldn't make the backup. Try again, or leave out the charts and sounds.";
      log(`Backup failed: ${e.message}`, "warn");
    }
  }

  let pendingBackup = null;
  let restoreArmed = false;
  function restoreStatus(text, isError = false) {
    const el = $("restore-status");
    el.textContent = text;
    el.classList.toggle("error", isError);
  }
  async function chooseBackup(file) {
    pendingBackup = null;
    $("restore-panel").hidden = true;
    restoreStatus("Reading the file…");
    try {
      const data = JSON.parse(await file.text());
      if (!data || data.app !== BACKUP_APP || !data.store || typeof data.store !== "object") throw new Error("not a POCKET backup");
      if (!Number.isInteger(data.version) || data.version > BACKUP_VERSION) {
        restoreStatus("This backup was made by a newer version of POCKET. Update POCKET, then try again.", true);
        return;
      }
      pendingBackup = data;
      const st = data.store, count = (k) => (Array.isArray(st[k]) ? st[k].length : 0);
      const parts = [`${count("presets")} songs`, `${count("routines")} routines`, `${count("userGrooves")} grooves`, `${count("userMeters")} meters`, `${count("sessions")} practice sessions`];
      if (Array.isArray(data.sounds)) parts.push(`${data.sounds.length} sounds`);
      if (Array.isArray(data.charts)) parts.push(`${data.charts.length} charts`);
      const when = data.exportedAt ? new Date(data.exportedAt).toLocaleString() : "an unknown time";
      $("restore-summary").textContent = `Backup from ${when}: ${parts.join(", ")}.${Array.isArray(data.charts) ? "" : " It has no charts or sounds, so yours stay as they are."}`;
      $("restore-panel").hidden = false;
      restoreStatus("");
      $("restore-merge").focus({ preventScroll: true });
    } catch {
      restoreStatus("POCKET couldn't read that file. Pick a backup file that POCKET saved.", true);
    }
  }
  function mergeStores(cur, inc) {
    const out = JSON.parse(JSON.stringify(cur));
    const addById = (key) => {
      const have = new Set((out[key] || []).map((x) => x.id));
      out[key] = (out[key] || []).concat((inc[key] || []).filter((x) => x && x.id && !have.has(x.id)));
    };
    const before = new Set((out.presets || []).map((p) => p.id));
    addById("presets"); addById("routines"); addById("userGrooves");
    out.userMeters = [...new Set([...(out.userMeters || []), ...(Array.isArray(inc.userMeters) ? inc.userMeters : [])])].slice(0, USER_METER_MAX);
    const dates = new Set((out.sessions || []).map((x) => x.date));
    out.sessions = (out.sessions || []).concat((inc.sessions || []).filter((x) => x && x.date && !dates.has(x.date)))
      .sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 200);
    // Practice time: the larger total for each day, so merging twice changes nothing.
    const days = { ...(out.practiceDays || {}) };
    for (const [k, v] of Object.entries(inc.practiceDays || {})) if (Number.isFinite(v) && v > (days[k] || 0)) days[k] = v;
    out.practiceDays = days;
    const logged = new Set((out.timingLog || []).map((x) => x.date));
    out.timingLog = (out.timingLog || []).concat((inc.timingLog || []).filter((x) => x && x.date && !logged.has(x.date)))
      .sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 100);
    const notes = { ...(out.presetNotes || {}) };
    for (const p of out.presets || []) if (!before.has(p.id) && inc.presetNotes && inc.presetNotes[p.id] !== undefined) notes[p.id] = inc.presetNotes[p.id];
    out.presetNotes = notes;
    return out;
  }
  async function applyBackup(mode) {
    const data = pendingBackup;
    if (!data) return;
    if (isRunning() || eng.status === "paused") { restoreStatus("Stop the click first, then restore.", true); return; }
    restoreStatus("Restoring…");
    let failed = 0;
    try {
      saveStore();
      const next = mode === "replace" ? data.store : mergeStores(loadStore(), data.store);
      if (Array.isArray(data.sounds)) {
        if (mode === "replace") { try { await soundStore("readwrite", (st) => st.clear()); } catch { failed++; } }
        const have = mode === "merge" ? new Set((await soundAll()).map((r) => r.id)) : new Set();
        for (const r of data.sounds) {
          if (!r || !r.id || !r.beat || have.has(r.id)) continue;
          try { await soundStore("readwrite", (st) => st.put({ id: r.id, label: r.label, sr: r.sr, added: r.added, beat: base64ToFloats(r.beat), accent: r.accent ? base64ToFloats(r.accent) : null }, r.id)); } catch { failed++; }
        }
      }
      if (Array.isArray(data.charts)) {
        if (mode === "replace") { try { await chartStore("readwrite", (st) => st.clear()); } catch { failed++; } }
        const have = mode === "merge" ? new Set((await chartsAll()).map((c) => c.id)) : new Set();
        for (const c of data.charts) {
          if (!c || !c.id || !c.data || have.has(c.id)) continue;
          try {
            const bytes = SND.fromBase64(c.data);
            await chartStore("readwrite", (st) => st.put({ name: c.name, added: c.added, size: c.size, data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }, c.id));
          } catch { failed++; }
        }
      }
      storeLocked = true; // the page is about to reload from what is stored
      localStorage.setItem(STORE_KEY, JSON.stringify(next));
      try { sessionStorage.setItem("pocket-restored", `${mode}:${failed}`); } catch { /* no message after the reload */ }
      location.reload();
    } catch (e) {
      storeLocked = false;
      restoreStatus("POCKET couldn't restore that backup. Nothing was changed on the settings side; try again.", true);
      log(`Restore failed: ${e.message}`, "warn");
    }
  }
  function announceRestore() {
    let flag = null;
    try { flag = sessionStorage.getItem("pocket-restored"); sessionStorage.removeItem("pocket-restored"); } catch { /* nothing */ }
    if (!flag) return;
    const [mode, failed] = flag.split(":");
    showToast(Number(failed) ? `Backup restored, but ${failed} item${failed === "1" ? "" : "s"} couldn't be stored.` : mode === "replace" ? "Backup restored." : "Added what was missing from the backup.");
  }

  async function renderData() {
    if (!$("pane-data") || $("pane-data").hidden && $("settings").hidden) return;
    const last = settings.lastBackup ? new Date(settings.lastBackup) : null;
    const days = last ? Math.floor((Date.now() - last.getTime()) / 86400000) : null;
    $("backup-last").textContent = last ? `Last backup: ${days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`}.` : "No backup saved from this device yet.";
    $("backup-share").hidden = !(navigator.canShare && typeof File === "function" && navigator.canShare({ files: [new File(["{}"], "x.json", { type: "application/json" })] }));
    try {
      const f = await backupFilesSize();
      $("backup-files-size").textContent = f.charts + f.sounds === 0 ? "(none yet)" : `(${f.charts} ${f.charts === 1 ? "chart" : "charts"}, ${f.sounds} ${f.sounds === 1 ? "sound" : "sounds"}, about ${fmtBytes(f.bytes)})`;
    } catch { $("backup-files-size").textContent = ""; }
    const st = $("data-storage");
    if (!navigator.storage || !navigator.storage.estimate) { st.textContent = "This browser doesn't say how much it stores or whether it will keep it."; $("data-persist").hidden = true; return; }
    const [est, kept] = await Promise.all([navigator.storage.estimate().catch(() => null), navigator.storage.persisted ? navigator.storage.persisted().catch(() => false) : false]);
    st.textContent = `${est && est.usage ? `POCKET is using ${fmtBytes(est.usage)} on this device. ` : ""}${kept ? "The browser has agreed to keep this data." : "The browser may clear this data if the device runs short on space or POCKET goes unused for a long time."}`;
    $("data-persist").hidden = kept || !navigator.storage.persist;
  }
  $("backup-save").addEventListener("click", () => makeBackup(false));
  $("backup-share").addEventListener("click", () => makeBackup(true));
  $("restore-choose").addEventListener("click", () => $("restore-file").click());
  $("restore-file").addEventListener("change", (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) chooseBackup(f); });
  $("restore-cancel").addEventListener("click", () => { pendingBackup = null; restoreArmed = false; $("restore-panel").hidden = true; restoreStatus(""); });
  $("restore-merge").addEventListener("click", () => applyBackup("merge"));
  $("restore-replace").addEventListener("click", () => {
    if (!restoreArmed) {
      restoreArmed = true;
      $("restore-replace").textContent = "Tap again to replace everything";
      setTimeout(() => { restoreArmed = false; $("restore-replace").textContent = "Replace everything"; }, 3000);
      return;
    }
    restoreArmed = false;
    $("restore-replace").textContent = "Replace everything";
    applyBackup("replace");
  });
  $("data-persist").addEventListener("click", async () => {
    let ok = false;
    try { ok = await navigator.storage.persist(); } catch { /* not allowed */ }
    $("data-storage").textContent = ok ? "The browser has agreed to keep this data." : "The browser didn't agree. Keep a backup file, and add POCKET to your Home Screen if you haven't.";
    if (ok) $("data-persist").hidden = true;
  });
  if (IS_PWA && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // ---------- timing feedback: the microphone listens while you play (D-051) ----------
  // Each stroke the microphone hears is matched to the nearest note of the click's grid (beats,
  // subdivisions, silenced beats and silent bars included) and its offset is shown live: a needle
  // between early and late, the running average and the spread. When you stop, a report shows where
  // you sit against the click, how steady you are, whether you drift, and how you got through the
  // silent bars of a gap-click run. The click-to-microphone delay is measured once (Calibrate) or
  // typed in. The click should come through headphones, or you say it plays through the speaker so
  // its echo is ignored.
  const mic = {
    stream: null, src: null, node: null, mute: null, kind: "",
    level: 0, flashUntil: 0,
    pending: [], hits: [], extras: 0, unmatched: 0, echoes: 0,
    recent: [], meta: null, lastReport: null, cal: null, calibrating: false,
  };
  const MIC_ERRORS = {
    unsupported: "The microphone isn't available here. Open POCKET from your Home Screen or in a normal browser tab.",
    denied: "POCKET can't use the microphone. Allow it for this page in your browser's settings, then try again.",
    nodevice: "No microphone was found.",
    error: "POCKET couldn't open the microphone.",
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const msText = (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(Math.round(v))} ms`;

  async function openMic(quiet = false) {
    if (mic.node) return { ok: true };
    const fail = (reason, message) => {
      if (!quiet || reason !== "unsupported") showToast(MIC_ERRORS[reason] || MIC_ERRORS.error);
      log(`Microphone: ${reason}${message ? ` (${message})` : ""}`, "warn");
      return { ok: false, reason };
    };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return fail("unsupported");
    // A page inside another page (such as a preview) may be forbidden the microphone by its host: not something to fix in settings.
    try { const pol = document.permissionsPolicy || document.featurePolicy; if (pol && typeof pol.allowsFeature === "function" && !pol.allowsFeature("microphone")) return fail("unsupported"); } catch { /* no policy API */ }
    let stream;
    try {
      ensureAudio();
      if (eng.ctx.state !== "running") await eng.ctx.resume();
      // Raw signal: the browser's echo cancelling, noise suppression and levelling would blur strokes.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    } catch (e) {
      return fail(e && (e.name === "NotAllowedError" || e.name === "SecurityError") ? "denied" : e && e.name === "NotFoundError" ? "nodevice" : "error", e && e.message);
    }
    try {
      const ctx = eng.ctx;
      const src = ctx.createMediaStreamSource(stream);
      let node = null;
      if (ctx.audioWorklet && typeof AudioWorkletNode === "function") {
        try {
          const url = URL.createObjectURL(new Blob([ONSET.workletSource()], { type: "text/javascript" }));
          await ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          node = new AudioWorkletNode(ctx, "pocket-onset", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { sensitivity: settings.micSensitivity } });
          node.port.onmessage = (e) => onMicMessage(e.data);
          mic.kind = "worklet";
        } catch (e) { node = null; log(`AudioWorklet unavailable (${e.message}); listening on the page thread instead`, "warn"); }
      }
      if (!node) {
        const size = 1024;
        const detector = new ONSET.OnsetDetector(ctx.sampleRate, { sensitivity: settings.micSensitivity });
        node = ctx.createScriptProcessor(size, 1, 1);
        node.onaudioprocess = (ev) => {
          const data = ev.inputBuffer.getChannelData(0);
          const first = Math.round(ev.playbackTime * ctx.sampleRate) - size;
          for (const o of detector.process(data, first)) onMicMessage({ type: "onset", time: o.frame / ctx.sampleRate, strength: o.strength });
          onMicMessage({ type: "level", level: detector.level });
        };
        node.setSensitivity = (name) => detector.setSensitivity(name);
        mic.kind = "script";
      }
      const mute = ctx.createGain();
      mute.gain.value = 0; // the processor needs an output path to run; nothing is played back
      src.connect(node);
      node.connect(mute);
      mute.connect(ctx.destination);
      Object.assign(mic, { stream, src, node, mute });
      setAudioSession();
      log(`Microphone open (${mic.kind}, ${ctx.sampleRate / 1000} kHz)`);
      renderTiming();
      return { ok: true };
    } catch (e) {
      for (const t of stream.getTracks()) t.stop();
      return fail("error", e.message);
    }
  }
  function closeMic() {
    if (!mic.node) return;
    try { mic.src.disconnect(); mic.node.disconnect(); mic.mute.disconnect(); } catch { /* already gone */ }
    if (mic.node.port) { try { mic.node.port.close(); } catch { /* closed */ } }
    for (const t of mic.stream.getTracks()) t.stop();
    Object.assign(mic, { stream: null, src: null, node: null, mute: null, kind: "", level: 0 });
    setAudioSession();
    renderTiming();
  }
  function setMicSensitivity(name) {
    settings.micSensitivity = name;
    if (mic.node) { if (mic.node.port) mic.node.port.postMessage({ sensitivity: name }); else if (mic.node.setSensitivity) mic.node.setSensitivity(name); }
  }
  function onMicMessage(m) {
    if (m.type === "level") { mic.level = m.level; return; }
    if (m.type !== "onset") return;
    mic.flashUntil = performance.now() + 140;
    if (mic.cal) { mic.cal.onsets.push({ time: m.time, strength: m.strength }); return; }
    if (!(eng.status === "playing" || eng.status === "countIn")) return;
    // Put the stroke on the click's clock: remove the time it took the click to reach your ears and the sound to reach the program.
    mic.pending.push({ time: m.time - (settings.micLatency || 0) / 1000, strength: m.strength });
  }
  function micReset() {
    Object.assign(mic, { pending: [], hits: [], extras: 0, unmatched: 0, echoes: 0, recent: [], lastReport: mic.lastReport });
    mic.startedPerf = performance.now();
    mic.meta = { date: new Date().toISOString(), bpm: settings.bpm, meter: currentMeter().label, sub: settings.subdivision, gaps: settings.gapMode !== "off" };
    renderTimingLive();
  }
  /** Match the strokes that are old enough to have their neighbours; called every frame while playing. */
  function micFrame(now) {
    if (!mic.pending.length || !eng.plan || !(eng.status === "playing" || eng.status === "countIn")) return;
    const ready = mic.pending.filter((o) => o.time <= now - 0.15);
    if (!ready.length) return;
    mic.pending = mic.pending.filter((o) => o.time > now - 0.15);
    let grid;
    try { grid = FEEDBACK.gridPoints(eng.plan, Math.max(0, ready[0].time - 1), ready[ready.length - 1].time + 1); } catch { return; }
    // With the click through the speaker the microphone hears it too: a faint stroke right on a click is that echo.
    const limit = Math.max(0.06, (settings.micEcho || 0) * 2.2);
    const kept = settings.micMode !== "speaker" ? ready : ready.filter((o) => {
      let best = null;
      for (const g of grid) if (g.sounded && (best === null || Math.abs(g.time - o.time) < Math.abs(best - o.time))) best = g.time;
      const echo = best !== null && Math.abs(o.time - best) <= 0.015 && o.strength < limit;
      if (echo) mic.echoes++;
      return !echo;
    });
    const m = FEEDBACK.matchOnsets(kept, grid);
    for (const h of m.hits) {
      h.bar += eng.barOffset; h.pos += eng.barOffset;
      mic.hits.push(h);
      mic.recent.push(h.offset * 1000);
      if (mic.recent.length > 16) mic.recent.shift();
      mic.last = h.offset * 1000;
    }
    mic.extras += m.extras.length;
    mic.unmatched += m.unmatched.length;
    if (m.hits.length) renderTimingLive();
  }

  // ---- live needle ----
  const NEEDLE_RANGE = 60; // ms either side of the click
  const needleColor = (ms) => (Math.abs(ms) <= 15 ? "var(--active)" : Math.abs(ms) <= 30 ? "var(--info)" : "var(--danger)");
  function renderTimingLive() {
    const box = $("timing-live");
    if (!box) return;
    const on = settings.listenOn && !!mic.node;
    box.hidden = !on;
    if (!on) return;
    const dots = $("tl-dots");
    const show = mic.recent.slice(-8);
    if (dots.children.length !== 8) { dots.textContent = ""; for (let i = 0; i < 8; i++) { const d = document.createElement("span"); d.className = "tl-dot"; dots.append(d); } }
    [...dots.children].forEach((d, i) => {
      const k = i - (8 - show.length);
      if (k < 0) { d.style.opacity = "0"; return; }
      const v = Math.max(-NEEDLE_RANGE, Math.min(NEEDLE_RANGE, show[k]));
      d.style.left = `${50 + (v / NEEDLE_RANGE) * 50}%`;
      d.style.opacity = String(0.2 + 0.8 * ((k + 1) / show.length));
      d.style.background = needleColor(show[k]);
      d.dataset.latest = String(k === show.length - 1);
    });
    const text = $("tl-text");
    if (!mic.hits.length) { text.textContent = eng.status === "idle" ? "Timing feedback is on. Start the click and play along." : "Listening… play along"; return; }
    const last = mic.last, avg = mic.recent.slice(-8).reduce((a, b) => a + b, 0) / Math.min(8, mic.recent.length);
    const mean = mic.recent.reduce((a, b) => a + b, 0) / mic.recent.length;
    const sd = mic.recent.length > 1 ? Math.sqrt(mic.recent.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (mic.recent.length - 1)) : 0;
    text.textContent = `${msText(last)} ${Math.abs(last) < 6 ? "on it" : last > 0 ? "late" : "early"} · average ${msText(avg)} · spread ±${Math.round(sd)} ms · ${mic.hits.length} hits`;
  }
  /** Level meter and hit lamp in the setup panel. */
  function micUiFrame() {
    if (!ts.open) return;
    const fill = $("ts-level-fill");
    const v = Math.min(1, Math.sqrt(mic.level) * 2.2);
    fill.style.width = `${Math.round(v * 100)}%`;
    $("ts-lamp").dataset.on = String(performance.now() < mic.flashUntil);
  }

  // ---- finishing a run ----
  function micFinish() {
    if (!mic.node && !mic.hits.length) return;
    if (mic.pending.length && eng.plan) micFrame(Infinity);
    const n = mic.hits.length;
    if (n < 8) {
      mic.pending = [];
      if (settings.listenOn && mic.node && performance.now() - (mic.startedPerf || 0) > 6000) showToast(`Timing feedback heard only ${n} hit${n === 1 ? "" : "s"}. Check that the microphone can hear you (Set up…).`);
      return;
    }
    const summary = FEEDBACK.summarize(mic.hits);
    mic.lastReport = { summary, meta: mic.meta || {}, extras: mic.extras, unmatched: mic.unmatched, echoes: mic.echoes, mode: settings.micMode, latency: settings.micLatency };
    settings.timingLog.unshift({
      date: (mic.meta && mic.meta.date) || new Date().toISOString(), bpm: (mic.meta && mic.meta.bpm) || settings.bpm, meter: (mic.meta && mic.meta.meter) || "",
      n, mean: summary.mean, sd: summary.sd, pocket: Math.round(summary.inPocket * 100), slope: summary.slope, gapDelta: summary.gapDelta,
    });
    settings.timingLog.length = Math.min(settings.timingLog.length, 100);
    saveStore();
    mic.pending = [];
    showToast(`Timing: ${n} hits, ${msText(summary.mean)}, spread ±${Math.round(summary.sd)} ms. Open “Last report”.`);
    renderTiming();
  }

  // ---- chips, summary ----
  function timingSummaryText() {
    if (!settings.listenOn) return "Off. The microphone listens while you play and shows how early or late each stroke is.";
    if (!mic.node) return "On. The microphone opens when you press Start.";
    const cal = settings.micLatency === null ? "not calibrated yet" : `delay ${Math.round(settings.micLatency)} ms`;
    return `Listening · ${settings.micSensitivity} sensitivity · click through ${settings.micMode} · ${cal}`;
  }
  function renderTiming() {
    const items = [
      { id: "off", label: "Off", spoken: "Timing feedback off" }, { id: "on", label: "Listen", spoken: "Timing feedback on: listen while I play" },
      { id: "setup", label: "Set up…", spoken: "Set up the timing feedback" }, { id: "report", label: "Last report…", spoken: "Show the last timing report" },
    ];
    chip(["timing-chips", "timing-chips-sheet"], items, (x) => (x.id === "off" ? !settings.listenOn : x.id === "on" && settings.listenOn), async (x) => {
      if (x.id === "setup") { openTimingSetup(); return; }
      if (x.id === "report") { openTimingReport(); return; }
      if (x.id === "off") { settings.listenOn = false; closeMic(); }
      else {
        settings.listenOn = true;
        const r = await openMic();
        if (!r.ok) { settings.listenOn = false; saveStore(); renderSetup(); }
      }
    });
    for (const id of ["timing-summary", "timing-summary-sheet"]) { const el = $(id); if (el) el.textContent = timingSummaryText(); }
    renderTimingLive();
    renderTimingSetup();
    renderTimingReport();
  }

  // ---- setup panel ----
  const ts = { open: false, lastFocus: null };
  function closeTimingPanels() { closeTimingSetup(); closeTimingReport(); }
  async function openTimingSetup() {
    ts.lastFocus = document.activeElement;
    if (!$("settings").hidden) closeSettings();
    closePresets(); closeMeterEditor(); closePolyEditor(); closeTrainerEditor(); closeFormEditor(); closeTimingReport(); closeProgress();
    ts.open = true;
    $("timing-setup").hidden = false;
    renderTimingSetup();
    $("ts-title").focus({ preventScroll: true });
  }
  function closeTimingSetup() {
    if (!ts.open) return;
    ts.open = false;
    $("timing-setup").hidden = true;
    saveStore();
    const back = ts.lastFocus && document.contains(ts.lastFocus) && ts.lastFocus.offsetParent ? ts.lastFocus
      : [...document.querySelectorAll("#timing-chips .chip, #timing-chips-sheet .chip")].find((el) => el.offsetParent && el.textContent.startsWith("Set up"));
    if (back) back.focus({ preventScroll: true });
  }
  function renderTimingSetup() {
    if (!ts.open) return;
    const status = $("ts-mic");
    status.textContent = mic.node ? `Microphone ready (${mic.kind === "worklet" ? "audio thread" : "page thread"}). Hit your drum: the lamp lights for every hit it hears.` : "The microphone is off. Turn on Listen, or press Calibrate or Open microphone.";
    $("ts-open").hidden = !!mic.node;
    renderChips($("ts-sens-chips"), [{ id: "low", label: "Low", note: "loud hits only" }, { id: "medium", label: "Medium" }, { id: "high", label: "High", note: "soft hits too" }], (x) => x.id === settings.micSensitivity, (x) => setMicSensitivity(x.id));
    renderChips($("ts-mode-chips"), [{ id: "headphones", label: "Headphones", note: "the mic hears only you" }, { id: "speaker", label: "Speaker", note: "the mic also hears the click" }], (x) => x.id === settings.micMode, (x) => { settings.micMode = x.id; });
    $("ts-latency").textContent = settings.micLatency === null ? "—" : String(Math.round(settings.micLatency * 10) / 10);
    $("ts-latency-down").disabled = settings.micLatency === null || settings.micLatency <= 0;
    $("ts-latency-up").disabled = settings.micLatency !== null && settings.micLatency >= 500;
    $("ts-calibrate").disabled = mic.calibrating || isRunning();
    if (!mic.calibrating && !$("ts-cal-status").dataset.msg) $("ts-cal-status").textContent = settings.micLatency === null ? "Not calibrated: strokes are compared with the click as heard, without correcting for the delay." : `Delay of ${Math.round(settings.micLatency)} ms is taken off every stroke.`;
  }
  async function calibrateMic() {
    const status = $("ts-cal-status");
    const say = (t) => { status.dataset.msg = "1"; status.textContent = t; };
    if (isRunning()) { say("Stop the click first."); return; }
    mic.calibrating = true;
    renderTimingSetup();
    say("Opening the microphone…");
    const r = await openMic();
    if (!r.ok) { mic.calibrating = false; say(MIC_ERRORS[r.reason] || MIC_ERRORS.error); renderTimingSetup(); return; }
    try {
      const ctx = eng.ctx;
      const buf = pickTake(kitBuffers(settings.sound), L.downbeat);
      const first = ctx.currentTime + 0.6;
      const times = Array.from({ length: 8 }, (_, i) => first + i * 0.8);
      mic.cal = { times, onsets: [] };
      say("Listening to the click… keep the room quiet and let the device hear its own speaker.");
      for (const t of times) { const src = ctx.createBufferSource(); src.buffer = buf; src.connect(eng.bus.click.in); src.start(t); }
      await sleep((first - ctx.currentTime + 8 * 0.8 + 0.6) * 1000);
      const { onsets } = mic.cal;
      mic.cal = null;
      const delays = [], strengths = [];
      for (const t of times) {
        const o = onsets.find((x) => x.time >= t - 0.02 && x.time <= t + 0.5);
        if (o) { delays.push((o.time - t) * 1000); strengths.push(o.strength); }
      }
      if (delays.length < 5) {
        say(`It only heard ${delays.length} of 8 clicks. The click has to come out of the speaker: take headphones off, turn the volume up, move closer or raise the sensitivity.`);
      } else {
        const med = (xs) => { const a = xs.slice().sort((p, q) => p - q); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
        const delay = med(delays);
        const spread = Math.max(...delays) - Math.min(...delays);
        settings.micLatency = Math.round(delay * 10) / 10;
        settings.micEcho = med(strengths);
        saveStore();
        say(`Measured ${Math.round(delay)} ms (${delays.length} of 8 clicks heard${spread > 12 ? `; they varied by ${Math.round(spread)} ms, so try again in a quieter room` : ""}). It is taken off every stroke.`);
      }
    } finally {
      mic.cal = null;
      mic.calibrating = false;
      if (!settings.listenOn) closeMic();
      renderTiming();
    }
  }
  $("ts-done").addEventListener("click", closeTimingSetup);
  $("ts-open").addEventListener("click", async () => { const r = await openMic(); if (!r.ok) $("ts-mic").textContent = MIC_ERRORS[r.reason] || MIC_ERRORS.error; renderTimingSetup(); });
  $("ts-calibrate").addEventListener("click", calibrateMic);
  $("ts-latency-down").addEventListener("click", () => { settings.micLatency = Math.max(0, Math.round((settings.micLatency - 1) * 10) / 10); delete $("ts-cal-status").dataset.msg; renderTimingSetup(); saveStore(); });
  $("ts-latency-up").addEventListener("click", () => { settings.micLatency = Math.min(500, Math.round(((settings.micLatency || 0) + 1) * 10) / 10); delete $("ts-cal-status").dataset.msg; renderTimingSetup(); saveStore(); });
  $("ts-latency").addEventListener("click", () => openKeypad({
    title: "Delay (ms)", value: settings.micLatency || 0, min: 0, max: 500, decimals: 0, unit: "ms", anchor: $("ts-latency"),
    onSet: (v) => { settings.micLatency = Math.round(v); delete $("ts-cal-status").dataset.msg; renderTimingSetup(); saveStore(); },
  }));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && ts.open && $("keypad").hidden) closeTimingSetup(); });

  // ---- report panel ----
  const tr = { open: false, lastFocus: null };
  function openTimingReport() {
    tr.lastFocus = document.activeElement;
    if (!$("settings").hidden) closeSettings();
    closePresets(); closeMeterEditor(); closePolyEditor(); closeTrainerEditor(); closeFormEditor(); closeTimingSetup(); closeProgress();
    tr.open = true;
    $("timing-report").hidden = false;
    renderTimingReport();
    $("tr-title").focus({ preventScroll: true });
  }
  function closeTimingReport() {
    if (!tr.open) return;
    tr.open = false;
    $("timing-report").hidden = true;
    const back = tr.lastFocus && document.contains(tr.lastFocus) && tr.lastFocus.offsetParent ? tr.lastFocus
      : [...document.querySelectorAll("#timing-chips .chip, #timing-chips-sheet .chip")].find((el) => el.offsetParent && el.textContent.startsWith("Last report"));
    if (back) back.focus({ preventScroll: true });
  }
  const pct = (v) => `${Math.round(v * 100)}%`;
  function renderTimingReport() {
    if (!tr.open) return;
    const rep = mic.lastReport;
    $("tr-empty").hidden = !!rep;
    $("tr-body").hidden = !rep;
    if (rep) {
      const s = rep.summary;
      $("tr-readout").textContent = msText(s.mean);
      $("tr-readout").style.color = needleColor(s.mean);
      $("tr-readout-sub").textContent = `${FEEDBACK.placement(s.mean)} · ${s.n} hits · ${FEEDBACK.consistency(s.sd)} (±${Math.round(s.sd)} ms)`;
      const lines = [
        `${pct(s.inPocket)} of your hits were within 20 ms of the click, ${pct(s.within30)} within 30 ms.`,
        s.early + s.late ? `${s.early} early and ${s.late} late hits beyond 20 ms.` : "Nothing was more than 20 ms away.",
        Math.abs(s.slope) >= 1 && s.n >= 12 ? `You ${s.slope > 0 ? "dragged" : "rushed"} by about ${Math.abs(Math.round(s.slope * 10) / 10)} ms every bar over the run.` : "No steady speeding up or slowing down.",
      ];
      if (s.silent.n >= 3 && s.click.n >= 3) lines.push(`Click bars: ${msText(s.click.mean)} (±${Math.round(s.click.sd)}). Silent bars: ${msText(s.silent.mean)} (±${Math.round(s.silent.sd)}).`);
      if (s.gapDelta !== null) lines.push(`Through the silent bars you ${Math.abs(s.gapDelta) < 6 ? "held your place" : s.gapDelta > 0 ? `slid ${Math.round(s.gapDelta)} ms later` : `crept ${Math.abs(Math.round(s.gapDelta))} ms earlier`}${s.resync !== null ? `; when the click came back you ${s.resync < 6 ? "stayed on the same spot" : `moved ${Math.round(s.resync)} ms`}` : ""}.`);
      const extra = [];
      if (rep.unmatched) extra.push(`${rep.unmatched} sounds were too far from any click note to count`);
      if (rep.extras) extra.push(`${rep.extras} doubled hits`);
      if (rep.echoes) extra.push(`${rep.echoes} click echoes ignored`);
      if (rep.latency === null || rep.latency === undefined) extra.push("the delay wasn't calibrated, so every number carries it");
      if (extra.length) lines.push(`Left out or noted: ${extra.join(", ")}.`);
      const ul = $("tr-lines");
      ul.textContent = "";
      for (const t of lines) { const li = document.createElement("li"); li.textContent = t; ul.append(li); }
      drawHistogram(s);
      drawByBar(s);
    }
    const list = $("tr-history");
    list.textContent = "";
    $("tr-history-empty").hidden = settings.timingLog.length > 0;
    for (const e of settings.timingLog) {
      const li = document.createElement("li");
      const when = new Date(e.date);
      li.textContent = `${Number.isNaN(when.getTime()) ? "" : when.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " · "}${fmtBpm(e.bpm)} BPM${e.meter ? ` ${e.meter}` : ""} · ${e.n} hits · ${msText(e.mean)} · ±${Math.round(e.sd)} ms · ${e.pocket}% in the pocket${Math.abs(e.slope) >= 1 ? ` · ${e.slope > 0 ? "dragging" : "rushing"} ${Math.abs(e.slope)} ms/bar` : ""}`;
      list.append(li);
    }
    $("tr-clear").hidden = settings.timingLog.length === 0;
  }
  function drawHistogram(s) {
    const box = $("tr-hist");
    box.textContent = "";
    const counts = s.hist.counts, top = Math.max(1, ...counts);
    counts.forEach((c, i) => {
      const lo = s.hist.min + i * s.hist.bin;
      const bar = document.createElement("span");
      bar.className = "tr-bar";
      bar.style.height = `${c ? Math.max(6, Math.round((c / top) * 100)) : 0}%`;
      bar.dataset.zone = Math.abs(lo + s.hist.bin / 2) <= 20 ? "pocket" : "out";
      bar.dataset.center = String(lo <= 0 && lo + s.hist.bin > 0);
      bar.title = `${lo} to ${lo + s.hist.bin} ms: ${c}`;
      box.append(bar);
    });
    box.setAttribute("aria-label", `Distribution of your hits from ${s.hist.min} ms early to ${s.hist.max} ms late. Most common: ${msText(s.hist.min + counts.indexOf(top) * s.hist.bin + s.hist.bin / 2)}. ${s.hist.under} earlier than ${s.hist.min} ms, ${s.hist.over} later than ${s.hist.max} ms.`);
    const axis = $("tr-hist-axis").children;
    axis[0].textContent = `${s.hist.min} ms early`;
    axis[2].textContent = `late +${s.hist.max} ms`;
    $("tr-hist-note").textContent = s.hist.under || s.hist.over ? `${s.hist.under} hits earlier and ${s.hist.over} later than the chart shows.` : "";
  }
  function drawByBar(s) {
    const svg = $("tr-bars");
    const bars = s.byBar;
    svg.textContent = "";
    const W = 320, H = 110, pad = 14, range = 60;
    const ns = "http://www.w3.org/2000/svg";
    const el = (name, attrs) => { const e = document.createElementNS(ns, name); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
    if (!bars.length) return;
    const x = (i) => pad + (bars.length === 1 ? (W - 2 * pad) / 2 : (i / (bars.length - 1)) * (W - 2 * pad));
    const y = (v) => H / 2 - (Math.max(-range, Math.min(range, v)) / range) * (H / 2 - 8);
    const slot = (W - 2 * pad) / Math.max(1, bars.length - 1);
    bars.forEach((b, i) => { if (b.gap) svg.append(el("rect", { x: x(i) - slot / 2, y: 0, width: slot, height: H, class: "tr-gap" })); });
    svg.append(el("line", { x1: 0, y1: H / 2, x2: W, y2: H / 2, class: "tr-zero" }));
    svg.append(el("rect", { x: 0, y: y(20), width: W, height: y(-20) - y(20), class: "tr-pocket" }));
    svg.append(el("polyline", { points: bars.map((b, i) => `${x(i)},${y(b.mean)}`).join(" "), class: "tr-line" }));
    bars.forEach((b, i) => svg.append(el("circle", { cx: x(i), cy: y(b.mean), r: 3.5, class: "tr-dot", fill: needleColor(b.mean) })));
    const first = bars[0].bar + 1, last = bars[bars.length - 1].bar + 1;
    svg.setAttribute("aria-label", `Average offset for each bar, from bar ${first} to bar ${last}. Shaded bars were silent.`);
    $("tr-bars-axis").textContent = `Bars ${first} to ${last}. Above the line = late, below = early. Shaded bars were silent.`;
  }
  $("tr-done").addEventListener("click", closeTimingReport);
  $("tr-clear").addEventListener("click", () => { settings.timingLog = []; saveStore(); renderTimingReport(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && tr.open) closeTimingReport(); });

  // ---------- practice progress (D-052) ----------
  // What POCKET already keeps, turned into pictures: minutes played per day (every run counts, in
  // either workspace), the streak, an optional weekly goal, the tempo you could play cleanly in each
  // Practice routine over time, and how your timing feedback is trending.
  const pg = { open: false, lastFocus: null, routine: null };
  const GOALS = [{ id: 0, label: "No goal" }, { id: 60, label: "1 h" }, { id: 120, label: "2 h" }, { id: 180, label: "3 h" }, { id: 300, label: "5 h" }];
  const svgEl = (name, attrs) => { const e = document.createElementNS("http://www.w3.org/2000/svg", name); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
  const svgText = (x, y, text, attrs = {}) => { const t = svgEl("text", { x, y, ...attrs }); t.textContent = text; return t; };
  const todayKey = () => PROGRESS.dayKey(new Date());
  function openProgress() {
    pg.lastFocus = document.activeElement;
    if (!$("settings").hidden) closeSettings();
    closePresets(); closeMeterEditor(); closePolyEditor(); closeTrainerEditor(); closeFormEditor(); closeTimingPanels();
    pg.open = true;
    $("progress").hidden = false;
    renderProgress();
    $("pg-title").focus({ preventScroll: true });
  }
  function closeProgress() {
    if (!pg.open) return;
    pg.open = false;
    $("progress").hidden = true;
    const back = pg.lastFocus && document.contains(pg.lastFocus) && pg.lastFocus.offsetParent ? pg.lastFocus : $("open-progress");
    if (back && back.offsetParent) back.focus({ preventScroll: true });
  }
  function renderProgress() {
    if (!pg.open) return;
    const today = todayKey();
    if (eng.creditFrom) creditPractice(); // include the run in progress
    const { thisWeek, lastWeek } = PROGRESS.weekTotals(settings.practiceDays, today);
    const st = PROGRESS.streaks(settings.practiceDays, today);
    $("pg-readout").textContent = PROGRESS.minutesText(thisWeek);
    const diff = Math.round((thisWeek - lastWeek) / 60);
    const goal = settings.weeklyGoal;
    $("pg-readout-sub").textContent = [
      goal ? `of ${goal} min goal (${Math.min(999, Math.round((thisWeek / 60 / goal) * 100))}%)` : "in the last 7 days",
      st.current ? `${st.current}-day streak` : "no streak yet",
      st.best > st.current ? `best ${st.best}` : "",
      lastWeek || thisWeek ? `${diff === 0 ? "same as" : `${diff > 0 ? "+" : "−"}${Math.abs(diff)} min vs`} the week before` : "",
    ].filter(Boolean).join(" · ");
    renderChips($("pg-goal-chips"), GOALS, (g) => g.id === settings.weeklyGoal, (g) => { settings.weeklyGoal = g.id; saveStore(); renderProgress(); });

    // --- minutes per day, last 14 days ---
    const days = PROGRESS.lastDays(settings.practiceDays, 14, today);
    const svg = $("pg-days");
    svg.textContent = "";
    const W = 320, H = 120, left = 6, bottom = 18, top = 8;
    const maxMin = Math.max(30, ...days.map((d) => d.seconds / 60), goal ? goal / 7 : 0);
    const slot = (W - left * 2) / days.length;
    const y = (min) => H - bottom - (min / maxMin) * (H - bottom - top);
    days.forEach((d, i) => {
      const h = H - bottom - y(d.seconds / 60);
      svg.append(svgEl("rect", { x: left + i * slot + slot * 0.18, y: y(d.seconds / 60), width: slot * 0.64, height: Math.max(d.seconds > 0 ? 2 : 0, h), rx: 2, class: "pg-bar", "data-today": String(d.key === today) }));
      svg.append(svgText(left + i * slot + slot / 2, H - 4, new Date(PROGRESS.dayDate(d.key)).toLocaleDateString(undefined, { weekday: "narrow" }), { class: "pg-axis", "text-anchor": "middle" }));
    });
    if (goal) {
      svg.append(svgEl("line", { x1: 0, y1: y(goal / 7), x2: W, y2: y(goal / 7), class: "pg-goal" }));
      svg.append(svgText(W - 2, y(goal / 7) - 3, `${Math.round(goal / 7)} min a day`, { class: "pg-axis", "text-anchor": "end" }));
    }
    const total14 = days.reduce((a, d) => a + d.seconds, 0);
    svg.setAttribute("aria-label", `Minutes practised each of the last 14 days, ${PROGRESS.minutesText(total14)} in all.`);
    $("pg-days-text").textContent = days.slice(-7).map((d) => `${new Date(PROGRESS.dayDate(d.key)).toLocaleDateString(undefined, { weekday: "short" })} ${PROGRESS.minutesText(d.seconds)}`).join(" · ");

    // --- clean tempo per routine ---
    const series = PROGRESS.cleanSeries(sessions);
    const names = [...series.keys()];
    if (!names.includes(pg.routine)) pg.routine = names.length ? sessions.find((x) => series.has(x.routine) && Number.isFinite(x.cleanTempo)).routine : null;
    $("pg-clean-empty").hidden = names.length > 0;
    $("pg-clean-box").hidden = names.length === 0;
    renderChips($("pg-routine-chips"), names.map((n) => ({ id: n, label: n })), (x) => x.id === pg.routine, (x) => { pg.routine = x.id; renderProgress(); });
    const cs = $("pg-clean");
    cs.textContent = "";
    if (pg.routine) {
      const pts = series.get(pg.routine), sum = PROGRESS.seriesSummary(pts);
      const lo = Math.min(...pts.map((p) => p.tempo)), hi = Math.max(...pts.map((p) => p.tempo));
      const pad = Math.max(4, (hi - lo) * 0.2), vmin = lo - pad, vmax = hi + pad;
      const px = (i) => 24 + (pts.length === 1 ? (W - 48) / 2 : (i / (pts.length - 1)) * (W - 48));
      const py = (v) => H - 20 - ((v - vmin) / (vmax - vmin)) * (H - 36);
      cs.append(svgEl("polyline", { points: pts.map((p, i) => `${px(i)},${py(p.tempo)}`).join(" "), class: "pg-line" }));
      pts.forEach((p, i) => {
        cs.append(svgEl("circle", { cx: px(i), cy: py(p.tempo), r: 4, class: "pg-dot" }));
        if (i === 0 || i === pts.length - 1) cs.append(svgText(px(i), py(p.tempo) - 8, String(p.tempo), { class: "pg-axis", "text-anchor": i === 0 && pts.length > 1 ? "start" : "end" }));
      });
      const first = new Date(pts[0].date), last = new Date(pts[pts.length - 1].date);
      cs.append(svgText(24, H - 4, first.toLocaleDateString(undefined, { month: "short", day: "numeric" }), { class: "pg-axis" }));
      cs.append(svgText(W - 24, H - 4, last.toLocaleDateString(undefined, { month: "short", day: "numeric" }), { class: "pg-axis", "text-anchor": "end" }));
      cs.setAttribute("aria-label", `${pg.routine}: clean tempo over ${sum.n} sessions, from ${sum.first} to ${sum.latest} BPM.`);
      $("pg-clean-text").textContent = `${pg.routine}: ${sum.n === 1 ? `${sum.latest} BPM so far` : `${sum.first} → ${sum.latest} BPM over ${sum.n} sessions (${sum.change === 0 ? "no change" : `${sum.change > 0 ? "+" : "−"}${Math.abs(sum.change)} BPM`})`}${sum.best > sum.latest ? `, best ${sum.best}` : ""}.`;
    }

    // --- timing feedback trend ---
    const ts2 = PROGRESS.timingSeries(settings.timingLog);
    $("pg-timing-empty").hidden = ts2.runs.length > 0;
    $("pg-timing-box").hidden = ts2.runs.length === 0;
    const tsvg = $("pg-timing");
    tsvg.textContent = "";
    if (ts2.runs.length) {
      const runs = ts2.runs.slice(-30), range = 60;
      const tx = (i) => 14 + (runs.length === 1 ? (W - 28) / 2 : (i / (runs.length - 1)) * (W - 28));
      const ty = (v) => H / 2 - (Math.max(-range, Math.min(range, v)) / range) * (H / 2 - 8);
      tsvg.append(svgEl("rect", { x: 0, y: ty(20), width: W, height: ty(-20) - ty(20), class: "pg-pocket" }));
      tsvg.append(svgEl("line", { x1: 0, y1: H / 2, x2: W, y2: H / 2, class: "pg-zero" }));
      tsvg.append(svgEl("polyline", { points: runs.map((r, i) => `${tx(i)},${ty(r.mean)}`).join(" "), class: "pg-line" }));
      runs.forEach((r, i) => {
        tsvg.append(svgEl("line", { x1: tx(i), y1: ty(r.mean + r.sd), x2: tx(i), y2: ty(r.mean - r.sd), class: "pg-err" }));
        tsvg.append(svgEl("circle", { cx: tx(i), cy: ty(r.mean), r: 3.5, class: "pg-dot" }));
      });
      tsvg.setAttribute("aria-label", `Your average offset and spread for each of the last ${runs.length} timing runs. Above the line is late.`);
      const recent = runs.slice(-5);
      const avgSd = recent.reduce((a, r) => a + r.sd, 0) / recent.length, avgPocket = recent.reduce((a, r) => a + (r.pocket || 0), 0) / recent.length;
      $("pg-timing-text").textContent = `Last ${recent.length} run${recent.length === 1 ? "" : "s"}: spread averaging ±${Math.round(avgSd)} ms, ${Math.round(avgPocket)}% of hits within 20 ms. Dots are your average offset (above the line = late), bars show the spread.`;
    }
  }
  $("open-progress").addEventListener("click", openProgress);
  $("open-progress-data").addEventListener("click", openProgress);
  $("pg-done").addEventListener("click", closeProgress);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && pg.open) closeProgress(); });

  // ---------- starting instantly (D-053) ----------
  // What makes Start feel late: waking the audio engine, building the click, starting the silent-mode
  // track, the delay before the first click, and, on a touch screen, waiting for the finger to lift.
  // So: the first touch anywhere builds everything and unlocks audio; with "keep audio ready" the
  // silent-mode track keeps playing between runs (and lets go after a few idle minutes or when you
  // leave the app); when everything is awake the first click comes 40 ms after the tap instead of
  // 120 ms; and Play/Start react when touched, not when released.
  let readyTimer = null;
  let unlocking = false;
  /** Everything Start needs is already running: no waiting on the engine, the track or the microphone. */
  const audioWarm = () => !!eng.ctx && eng.ctx.state === "running" && (!settings.playOnSilent || silentState.status === "on") && (!settings.listenOn || !!mic.node);
  /** First touch (pointer down): build what can be built without a gesture. */
  function prepareAudio() {
    try { ensureAudio(); } catch { return; }
    try {
      if (settings.polyOn) kitBuffers(settings.polySound);
      if (settings.grooveOn && DRUM_VOICES.length) drumBuffers();
    } catch { /* built when first needed */ }
  }
  /** Touch released, key pressed or click: the gestures browsers accept for starting audio. */
  async function unlockAudio() {
    if (!eng.ctx || unlocking) return;
    unlocking = true;
    try {
      armReadyTimer();
      if (settings.keepReady && settings.playOnSilent) { setAudioSession(); startSilentTrack(); } // synchronously, inside the gesture
      if (eng.ctx.state === "suspended") { try { await eng.ctx.resume(); } catch { /* the next gesture tries again */ } }
      if (settings.keepReady && settings.listenOn && !mic.node && !mic.warmTried) { mic.warmTried = true; openMic(true); }
    } finally { unlocking = false; }
  }
  function armReadyTimer() {
    clearTimeout(readyTimer);
    if (settings.keepReady) readyTimer = setTimeout(releaseReady, READY_IDLE_MS);
  }
  /** Let go of the audio session (other apps can play again) once POCKET has sat idle. */
  function releaseReady() {
    clearTimeout(readyTimer);
    if (isRunning() || eng.status === "paused") { armReadyTimer(); return; }
    stopSilentTrack();
    if (eng.ctx && eng.ctx.state === "running") eng.ctx.suspend().catch(() => {});
    log("Audio released (idle); the next touch wakes it");
  }
  document.addEventListener("pointerdown", prepareAudio, { capture: true, passive: true });
  for (const type of ["pointerup", "touchend", "click", "keydown"]) document.addEventListener(type, unlockAudio, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => { if (document.hidden && !isRunning() && eng.status !== "paused") releaseReady(); });
  /** Run `action` when the key is touched if everything is awake (else when it is released, as before). */
  function onPress(el, action) {
    let swallowClickUntil = 0;
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.isPrimary === false || !audioWarm()) return;
      swallowClickUntil = performance.now() + 800; // the click that follows this press is not a second press
      action();
    });
    el.addEventListener("click", () => {
      if (performance.now() < swallowClickUntil) { swallowClickUntil = 0; return; }
      action();
    });
  }
  onPress($("start"), () => (isRunning() ? stop() : eng.status === "paused" ? start(true) : start()));
  onPress($("cc-play"), () => (isRunning() ? pause() : eng.status === "paused" ? start(true) : start()));
  $("opt-ready").checked = settings.keepReady;
  $("opt-ready").addEventListener("change", (e) => {
    settings.keepReady = e.target.checked;
    saveStore();
    if (settings.keepReady) { armReadyTimer(); if (settings.playOnSilent) { setAudioSession(); startSilentTrack(); } }
    else if (!isRunning() && eng.status !== "paused") { clearTimeout(readyTimer); stopSilentTrack(); }
    log(`Keep audio ready: ${settings.keepReady ? "on" : "off"}`);
  });

  // ---------- boot ----------
  announceRestore();
  buildDial();
  applyConcept();
  applyLayout();
  setWorkspace(settings.workspace);
  renderTempo();
  renderBeats();
  renderSetup();
  renderChecks();
  renderPresets();
  renderGap();
  renderMetrics();
  renderAwake();
  updateAwake();
  setInterval(renderMetrics, 500);
  requestAnimationFrame(frame);
  log(`Loaded ${IS_PWA ? "home-screen build" : "preview"} in ${BROWSER.label}. Press Start to enable audio.`);
})();
