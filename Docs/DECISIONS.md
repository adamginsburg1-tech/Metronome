# Decisions

Log of decisions with the reason and what would reopen them. Newest last.
Plan references are to `POCKET_Master_Plan.pdf` section numbers.

## D-001 · Native SwiftUI + AVAudioEngine for the app (plan §06)
Adopted from the plan. Web/PWA only for throwaway UI prototypes.

## D-002 · Timing core is a platform-independent Swift package
**Decision:** The clock math lives in `PocketDomain` (no Apple frameworks) at the
repo root `Package.swift`. The Xcode app will depend on it as a local package.
**Why:** Lets the most critical code be built and tested anywhere, including
Linux CI and cloud sessions without Xcode. Matches §09 `Domain/ (models, timing math)`.
**Reopen if:** A SwiftData model needs to live in the same module.

## D-003 · Exact rational time, rounded once per event
**Decision:** Positions are `Rational` (Int64) fractions of a whole note. An
event's frame is `round(anchor + k × step)` with `step` = exact frames per grid
step. Never accumulate rounded intervals.
**Why:** §06 "calculate absolute frames rather than repeatedly rounding
intervals". Tests show adding a rounded interval drifts >100 frames in an hour
of septuplets at 113.37 BPM; the plan stays within ½ frame.
Arithmetic traps on overflow instead of producing a wrong time.

## D-004 · Segment boundaries quantized to 2⁻²⁰ frame
**Decision:** Each segment's start is stored as whole frames + a fraction
rounded to 1/1,048,576 frame.
**Why:** Exact sums of many tempos with prime BPMs overflow Int64 after a few
dozen changes (observed in testing). The quantization error is ≈20 ps per
boundary at 48 kHz, i.e. inaudible even after thousands of changes.

## D-005 · Meter unit grid; accents per unit; subdivision per unit
**Decision:** The click grid is `numerator × subdivision` equal steps per bar.
Subdivision divides the *meter unit* (denominator note). Accents are a per-unit
map (`downbeat`, `group`, `normal`, `muted`) independent of subdivision.
BPM refers to an explicit `beatUnit` (default: dotted note for compound meters).
**Why:** §07 timing semantics. Handles 7/8 (2+2+3), 6/8 in two (mute non-group
units), tuplets 2–8, without special cases.
**Reopen if:** Swing or per-beat (rather than per-unit) subdivision in odd
meters proves more natural in practice.

## D-006 · Tempo stored to 0.01 BPM; supported range 20–300
From §09 milestone 1. `Tempo(bpm: Double)` rounds to hundredths.

## D-007 · Tempo changes take effect on a bar boundary via a new plan
**Decision:** `PlaybackPlan` is immutable. A change builds a new plan with
`changing(fromBar:)`; events before that bar keep identical frames. The
TransportController (not yet built) will swap plans and bump a generation ID so
the scheduler drops stale events.
**Why:** §06 "map tempo changes to explicit beat/bar boundaries… without double triggers".

## Open (from plan §12)
- **Native tooling:** which Mac/Xcode, target iPad model and iPadOS version, and
  how personal builds get installed (free provisioning vs paid membership).
  Package currently declares iOS 17 / macOS 14 minimums — confirm.
- **Visual direction:** A (Studio instrument) is provisional; compare A/B/C.

## D-008 · Run a web spike before committing to native (2026-11-25)
**Decision:** Build a Quick Click web test (`web/`) and run it on the owner's
iPad before choosing web-first or native for M0–M2.
**Why:** A web app removes the "native tooling" risk (no Mac, Xcode or paid
developer account; builds don't expire after 7 days) and can be built and tested
from a cloud session. Known web weaknesses on iPad Safari: audio usually stops in
the background, limited interruption/route information, no Web MIDI, storage the
browser can clear. These hit performance features (M5–M6) more than practice.
**Decide after:** the three checks in the test (30-minute steady run,
interruptions, offline from the Home Screen). If they pass, go web-first for
M0–M2 and keep native (or a Capacitor wrapper) for MIDI/stage work.

## D-009 · Web timing uses double seconds, computed absolutely
**Decision:** `web/src/timing.js` mirrors the Swift model but uses seconds as
doubles on the AudioContext clock instead of rationals and frames.
**Why:** Web Audio's API takes seconds and rounds to frames itself. Computing
`anchor + k × step` directly keeps error below 1 µs over an hour (tested), so
exact rationals add nothing here.

## D-010 · Late clicks are skipped, not played late
**Decision:** If the scheduler wakes after a click's time has passed, that click
is dropped and counted as "missed".
**Why:** A late click is a wrong click. Counting misses makes timer starvation
visible in the test instead of hiding it as jitter.

## D-011 · Keep the screen awake: Off / While playing / Always (default Always)
**Decision:** A "Keep screen awake" setting uses the Wake Lock API, and falls
back to a muted, inline, looping silent video (media from NoSleep.js, MIT) when
Wake Lock is missing or refused. If the fallback needs a user gesture, the next
tap anywhere starts it. The page shows which method is active.
**Why:** The iPad must not dim or auto-lock mid-practice. Wake Lock is not
available everywhere (older iPadOS, some embedded views), so a fallback is needed.
**Limit:** This only prevents dimming and auto-lock while the page is in
front. A web page cannot unlock the iPad or override the side button; a native
app has the same limit (`isIdleTimerDisabled`).

## D-012 · Support and compare Chrome as well as Safari
**Decision:** The web test detects the browser and engine and shows it in the
diagnostics and report, with install steps for that browser (Chrome on iPad:
Share icon in the address bar → Add to Home Screen).
**Why:** The owner wants Chrome covered. On iPad, Chrome uses Apple's WebKit
engine like every other browser, so audio behaviour should match Safari, but
features such as Wake Lock and home-screen installs can differ between
Safari and apps built on WebKit. Running the checks in both settles it.

## D-013 · Tempo changes land on the next beat; segments may start mid-bar (owner, O-1)
**Decision:** While playing, a tempo change takes effect on the next beat of the
tempo's beat unit; a setting switches to the next bar. Meter, subdivision and
accent changes always land on the next bar line.
**Engine:** Segments can now be measured in grid events and may start mid-bar
(`startGrid` is derived, not stored). A pattern may only change at grid 0; the
plan rejects anything else. New API in both cores: `firstBoundary(atOrAfter:unit:)`
/ `firstBoundaryAtOrAfter(t, unit)`, `changing(at:)` / `changingAt(pos)`,
`beatGrids`, and `grid` on each event. Earlier events still never move.

## D-014 · Pause in Quick Click (owner, O-3)
Pause silences at once and keeps bar count and elapsed time; Resume continues
from the next bar number. Stop sits beside Resume while paused.

## D-015 · Count-in modes (owner, O-4)
Every start (including Resume, default) / First start only (first Start after
opening) / Off, with a 1- or 2-bar length.

## D-016 · The click plays in silent mode (owner requirement)
**Decision:** On by default, with a setting to turn it off. Two methods together:
`navigator.audioSession.type = "playback"` where supported (Safari 16.4+), and a
looping, inaudible `<audio>` track started from the Start tap, which moves the
page into playback in browsers without that API (likely Chrome on iPad). The
track keeps playing while paused and stops on Stop.
**Trade-off:** Playback audio may pause music from other apps, which matters if
you play along to a track. The test checklist now checks both. A native app
would face the same choice (`.playback` vs `.mixWithOthers`).

## D-017 · Compare the three concepts live in the web test (M0)
**Decision:** Build concepts A, B and C (plan §04) as switchable looks on the
working Quick Click instead of static mockups, so they are judged by playing.
A adds the plan's left rail; B adds a tempo dial; C hides setup behind one
button and uses a moving beat bar instead of a full-screen flash.
**Next:** the owner picks one (checklist "4 · Design concepts"); the winner is
carried into the Practice screens. Dark-only for now by design.

## D-018 · Concept D "Console" from the owner's reference (2026-11-26)
Added as a fourth switchable concept rather than replacing A–C, so it can be
compared on the same flows. Takes the reference's visual language (LCD,
coloured transport keys, tan/green-lit keycaps, mono uppercase, knob, status
strip), not its exact layout. Setlist and sound-layer panels wait for the
Library and Groove milestones.

## D-019 · Settings sheet; keep the playing surface clean (owner, 2026-11-26)
**Decision:** Main screen: tempo, ±/TAP, beats, meter, subdivision, volume.
Everything else, including the design-concept switch and the test results,
moves to a Settings sheet with tabs Click / Look / iPad / Test. Meter and
subdivision also appear in Settings so the Stage look (which hides them) can
still change them.
**Why non-modal:** the plan's rule that Stop is always reachable. The sheet
ends above the transport bar instead of covering the whole screen.

## D-020 · Practice ladder as one plan, stages rounded to whole bars (M2)
**Decision:** The interval ladder compiles to a single PlaybackPlan (count-in,
play, then silent rest + 1-bar count-in at the next tempo, play, …). Stage and
rest lengths round to whole bars. Repeat/Step down splice a new tail in at the
next rest; the head is reused unchanged, so no earlier click moves. Pause →
Resume restarts the current stage with a count-in. Sessions are stored on this
device (localStorage) until the persistence layer exists (plan §08).
**Why whole bars:** every stage starts on a downbeat, which matters more for
footwork than exact 30.0 s stages.
**JS core:** adds `segmentSpan(i)` / `segmentCount` (not yet in Swift; the native
app will need the same when Practice is ported).

## D-021 · Synthesized click kits now, samples in M3 (2026-11-26)
Eight synthesized kits with level-specific voices, a sticks count-in, accent
style and a separate subdivision volume, plus a Sound tab with previews. Chosen
over recordings for now: no licensing, no download, deterministic and testable.
Owner auditions and picks; recorded percussion and groove layers stay in M3.

## D-022 · Keep-awake runs both methods on iPad; sounds v2 (owner feedback, 2026-11-26)
**Screen slept in Chrome on iPad.** Chrome there is WebKit and can report a wake
lock that doesn't hold. On WebKit the Wake Lock and the silent inline video now
run together; the video sits on screen (4 px, nearly transparent) so iPadOS
doesn't pause it as invisible; a watchdog (5 s) and a pause listener restart
whichever drops; a refused lock is retried after a tap or a return to the page.
**Sounds not great.** Rebuilt the synthesis (band-limited waves, struck-object
envelopes, metallic hat, room, loudness matching). If v2 still isn't right,
next options: tune by ear from the owner's notes, import your own recorded
sounds, or licensed samples (M3).

## D-023 · Sample engine with a CC0 starter set (owner, 2026-11-26)
**Decision:** Recorded kits are the default. Source: VCSL (CC0), seven kits,
processed by a committed tool so onsets, lengths and loudness are consistent.
Synthesized Tick, Beep and Digital stay; synthesized versions of instruments
we now have recordings for are removed. Samples are inlined into the page so
offline use keeps working.
**Next:** owner auditions; replace or add kits with the owner's own recordings
through the same tool (`manifest.json` → `build-samples.mjs`); an on-device
importer can follow.

## D-024 · Immediate tempo and accent changes; sample mapping fixes (owner, 2026-11-26)
**Owner:** "Tapping a beat to change the pattern should happen immediately. Same
with tempo changes." Also heard accents on the wood block where there shouldn't be any.
**Changes:**
- Tempo changes default to **Immediately** (next unscheduled click, ≤ ~150 ms);
  Next beat / Next bar remain. Stored "beat" (the old default) migrates once.
- Accent changes land on the next click, mid-bar if needed. Both cores now allow
  a pattern change mid-bar when meter and subdivision are unchanged
  (`sameGrid` / `hasSameGrid`), and add a "step" boundary (`ChangeBoundary.step`).
  Meter/subdivision changes still wait for the bar line.
- **Wood block:** the normal level rotated `wood_click_mp` with `wood_click2_mp`,
  a different, much brighter block (pitch 1375 vs 2870 Hz), so every other beat
  sounded accented. Normal now uses one take.
- **Log drum:** VCSL's "Hi" files measure lower (≈155 Hz) than "Lo" (≈185 Hz);
  accents now get the higher tongue.
- New test: takes rotated within a level must match in brightness.

## D-025 · POCKET's own tempo keypad (owner, 2026-11-26)
Owner: Quick Click should open a number-only keyboard. iPadOS shows the full
keyboard (numbers layout) even for `inputmode="decimal"`, so tapping the tempo
now opens an in-app pad (0–9, ".", delete, Cancel, Set) anchored under the
number, styled per concept. Up to 5 digits and 2 decimals; 20–300 validated.
Hardware keys supported. The text field is removed.

## D-026 · HIG pass, presets, number pad everywhere (owner, 2026-11-26)
- **HIG review** (`Docs/HIG_REVIEW.md`): 44 px workspace switch; D note contrast;
  system interruptions now **pause** instead of stop (headphones, calls, other
  apps, background), keeping bar and practice stage; hardware arrow keys for
  tempo (Shift for 5); confirmations for saves.
- **Presets:** named Quick Click setups stored on the device; Save as new vs
  Update kept separate; two-tap delete; three starter presets.
- **Number pad** generalized (range, decimals, unit) and used for the Practice
  setup values as well as the tempo.

## D-027 · Gap click in the timing core (2026-11-26)
Gaps are a property of the plan (`gaps` option / `GapPattern`), not of the
pattern: `cycle(play, mute)` or `random(percent, seed, warmUp 2, maxInARow 2)`.
Gap decisions are per music bar, so timing never changes and `withGaps` can swap
them mid-run. The random function is a 32-bit hash implemented identically in
JS and Swift; both test suites check the same 64-bar sequence for seed 12345 at 30%.
Gap clicks are still returned (flagged) for the beat lights when asked, so the
lights can stay on or go dark.

## D-028 · Practice routine library (2026-11-26)
Routines replace the single ladder: kinds `ladder` and `subdivisions`, each with
its own meter, accents, subdivision(s), gap click and timings; stages are
`{bpm, sub}`. Five starter routines from plan §07 (the drum-set independence one
uses a click on 2 and 4 until grooves exist). Routine gap click is a small set of
choices rather than the full Click gap controls, to keep setup short. Library is
stored on the device like presets.

## D-029 · Look D (Console) is the default for now; redesign later (owner, 2026-11-27)
Owner: "Preferred look is D for now. It needs to be overhauled eventually because
it looks terrible." D becomes the default for new devices; A–C stay switchable.
A proper visual redesign of D is on the backlog; it should start from the
owner's specific complaints and reference images, not from more variants.

## D-030 · Swing on paired subdivisions, in both timing cores (2026-11-27)
Swing is a pattern property (50–75%), applied only for ÷2, ÷4 and ÷8: odd grid
points move later by (swing − 50)/50 of a step. Even grid points (beats, bar
lines, segment anchors) never move, so tempo changes, gaps and bar maths are
untouched; swing can change mid-bar like accents. JS and Swift compute the same
offsets (tests check frames/times in both). Practice routines stay straight for now.

## D-031 — Dense Command Center is the default layout; Clean is a setting
Following the owner's Master Click reference, the default screen is a dense
"Command Center": Now playing (LCD + knob), big transport keys (Stop, Play/Pause,
Prev, Next song), one-tap toggles (count-in, gap, beat-one accent, tempo lock,
panic restart), live counters (bar, beat, elapsed, config), a setlist built from
presets with Next up / After that, the click engine panel and per-preset song
notes. The earlier layout stays as **Settings → Look → Layout → Clean**. Both
layouts drive the same engine and settings; only `data-layout` changes. Tempo
lock blocks every tempo input (nudges, tap, dial, keypad, arrow keys).

## D-032 — Bundled UI font and gradient keys (console look)
The monospace face in look D read as a terminal, not an instrument. Look D now
uses Barlow Semi Condensed (SIL OFL 1.1, `web/src/fonts`), weights 500–800, inlined
as base64 by `build.mjs` so it works offline (~96 KB). Monospace stays only for
logs and test reports. Every key uses one gradient recipe (lit top edge, sheen on
the upper half, solid base that compresses on press), coloured per role: green
play, amber pause, red stop, tan choices, dark keys, green-glow "on" state.

## D-033 — Grooves: drum layers on the click's clock, per-song mixer
A groove is a short pattern on a 16th grid (two steps per eighth in /8 meters),
lanes kick, snare, hi-hat, open hat, shaker, tambourine, each step rest / ghost /
hit / accent. `PlaybackPlan.grooveEventsIn` computes hit times from the same
segments as the clicks, so grooves follow tempo changes (including mid-bar), meter
changes, gap bars (silent) and swing, and stay out of the count-in. Swing warps every
position inside a pair of click steps the same way, so groove offbeats land exactly
on swung clicks; with an unpaired click (e.g. quarters) the groove swings eighths.
13 starter grooves (4/4, 3/4, 5/4, 6/8, 7/8, 12/8); picking one sets its meter and
swing (at the bar line while playing). Edits apply from the next scheduled step;
users can save, update and delete their own grooves. Mixer: click, kick, snare,
hats, shaker, tambourine, each volume / pan / mute, through per-channel Web Audio
buses. Groove choice, edits, on/off and mix are saved with each preset (song).
Closed hat chokes a ringing open hat. Grooves are off in the Practice workspace.
Samples: VCSL (CC0); the kick is a muted concert bass drum because VCSL has no kit kick.

## D-034 — Swing steps follow drum-machine convention
Swing choices are now 50 Straight, 54 Light, 58 Relaxed, 62 Medium, 67 Triplet,
70 Heavy, 75 Max. Basis (web research, Roger Linn's LM-1 convention used by Akai MPC
and most DAWs): 50 is straight; 67 (66⅔ exact) is the 2:1 triplet feel; the common
steps are 54, 58, 62, 66, 70; 75 is the usual maximum. Earlier values 55, 60 and 72
were not standard steps; saved songs map 55→54, 60→58, 72→70. Genre labels are
omitted because sources disagree on them. The engine and Swift core already accept
50–75, so no timing change.

## D-035 — Groove swing pairs on the groove's own grid
A groove swings the pairs of its own notes, not the click's: a groove with any note
on an odd sixteenth pairs sixteenths; otherwise it pairs eighths. Pairs restart each
bar. Under any click (quarters, eighths, triplets, sixteenths) an eighth groove
swings its eighths to the same share (0.67 at 67%), and a sixteenth groove swings its
sixteenths. Previously the pair followed the click, so a sixteenth groove under a
quarter-note click swung its eighths and left its sixteenths even, and an eighth
groove under a sixteenth click stayed straight. Clicks are unchanged.

## D-036 — Swift core has grooves
`PlaybackPlan.grooveHits(in:groove:)` (frames, exact rationals) mirrors the web
core's `grooveEventsIn`: same grid, tempo following, count-in and gap silence, and
the groove-owned swing pairing of D-035 (playhead lane ignored, pairs restart each
bar). `segmentFrames(_:)` ports `segmentSpan`. Parity is checked by giving both
test suites the same cases and frame values (48 kHz).

## D-037 — Kit kick is synthesized; concert kick stays as an option
VCSL has no drum-kit kick, and the muted concert bass drum is soft and boomy. The
default kick is now synthesized at build time (sine body with pitch drop, 2nd
harmonic, beater click), with two takes per level. Through a 150 Hz small-speaker
filter it keeps as much level in its first 30 ms as the concert kick (0.52 vs 0.53
of full RMS at accent). Groove panel › Kick sound: Kit (default) or Concert.

## D-038 — PDF charts per song in the web test
Command Center › Song notes panel gains a Chart tab: one PDF per song (preset),
stored on the device in IndexedDB (falls back to memory if storage is blocked),
deleted with the song. Rendered with pdf.js 3.11.174 legacy build (Apache-2.0,
`web/src/vendor/pdfjs`), inlined as inert text and started only when a chart is
first shown, with a main-thread fallback if worker threads are blocked. Fit page
(default) or fit width; pages turn with buttons, a tap on the left/right third,
←/→ or Page Up/Down (Bluetooth page-turner pedals). Remove needs two taps. The
native app will use PDFKit + PencilKit as planned; this is the web stand-in.
Page size: the build grows ~1.5 MB.

## D-039 — MIDI control core (platform-independent)
iPad browsers have no Web MIDI, so MIDI waits for the native app (plan §08, M6).
The logic is built and tested now in `Domain/MIDI`, so the app only has to pass
Core MIDI bytes in and act on the result:
- `MIDIParser`: running status, real-time bytes anywhere, SysEx skipped, note-on
  velocity 0 = note-off, state kept across packets.
- `MIDIRouter` + `MIDIMapping`: actions (play/pause, stop, next/previous song, tap,
  tempo ±, panic, count-in, gap, chart pages); a press is note-on, a CC rising
  through 64 (fires once until released) or a program change; per-trigger debounce
  (120 ms default); channel filter (omni or 1–16); learn binds the next press and
  moves a pedal off any other action; clear one or all; Codable for per-device saving.
- `MIDIDeviceMonitor`: connect/disconnect events with on-screen copy.

## D-040 — Transport controller (platform-independent)
`Domain/Transport/TransportController.swift` is the plan §06 transport contract as a
pure value type, so the native app's audio layer only starts the engine, plays the
clicks it is handed and reports what the system did:
- States: idle → preparing → count-in → playing ↔ paused → idle; `interrupted`
  ("Stopped by the system") leaves only by Start or Dismiss.
- Commands return effects (`startAudio`, `silence`, `releaseAudio`); every start,
  pause and stop bumps a generation ID, and each `ClickBatch` carries one, so the
  audio layer drops stale clicks (D-007).
- Changes while playing follow the web test: tempo lands on the next unscheduled
  click (or next beat/bar, per setting) and several changes combine; accent-only
  changes land on the next click; meter/subdivision on the bar line; the count-in
  keeps its own pattern. `queued` and `landed` drive "Next beat: …" / "Now …".
- Count-in modes every start / first start only / off, 1–2 bars. Pause keeps the
  bar count and elapsed time; Resume continues from the next bar.
- System: interruptions (audio taken over, output changed, background) pause with
  the UX message and never resume; skipped clicks pause in the background and show
  a non-blocking "Timing hiccup" on screen; a failed start returns to Ready (or
  stays Paused for a failed Resume) with "No sound yet"; a dead engine is
  `interrupted`. Message copy lives in `TransportNotice` so both apps say the same.
- Pedals: `perform(_ MIDIAction)` handles play/pause, stop, tempo ±1, count-in,
  panic restart; other actions return nil for the app. `TapTempo` matches the web.

## D-041 — Accessibility pass (web test)
axe-core 4.10 across the dense layout, Groove, Practice and every Settings tab:
contrast passes; fixed the five findings (song-notes tabpanel on a textarea,
missing level-one heading, a second banner landmark in the Settings sheet,
keyboard access to the scrolling event log). VoiceOver names: chips with a note
read "7/8, 2+2+3" / "Rock eighths, 4/4" / "Kit, synthesized" instead of running
together; subdivision chips read "Subdivide by 3" / "No subdivision"; groove steps
read "Kick, beat 2, step 3: accent"; pan sliders read "30% left" / "Centre",
volume says when muted; Prev/Next say "Previous song" / "Next song".
Reduce Motion now removes every transition; Increase Contrast brightens muted text
and outlines keys. Page zoom at 125%, 150% and 200% shows no overflow or clipping.

## D-042 — Your own sounds (web test)
Settings › Sound › **Your sounds**: Add sound… takes a recording from the Files app
(WAV, AIFF, MP3, M4A; anything the browser decodes, WAV also without Web Audio),
up to 20 MB, up to 12 sounds. It goes through the same clean-up as the built-in
samples — `prepareSample` moved from `tools/build-samples.mjs` into `sounds.js`
(rebuilt samples are byte-identical) — so it starts on the hit, the tail stops at
−60 dB or 1 s, and it is loudness-matched to the kits. Mixed to mono.
- One file is the beat; Add accent… adds a second file for bar one and group
  accents (resampled if the rates differ). Subdivisions use the beat, quieter.
- Stored on the device in IndexedDB (`pocket-sounds`); named from the file name.
  Without storage it still works until POCKET closes and says so.
- Delete takes two taps; songs using a deleted sound fall back to Wood block.
- Messages for unreadable files, silent recordings, oversize files and the limit.
Native: the same flow with the document picker and AVAudioFile.

## D-043 — Practice in the Command Center layout
In the dense layout, Practice now matches the Command Center: routine library and
"This routine" side by side in boxed panels with the blue section labels; the
stage preview on the green display; while running, phase, tempo, subdivision,
countdown and stage line share one green display like Now playing, with large
Repeat / Step down keys; the session summary and history are boxed the same way.
The Clean layout is unchanged. Fixed on the way: Now playing's display text leaked
into Practice in the dense layout (its display rule beat the hide rule), and the
accessibility pass had given the song-notes wrapper an id already used by the
Notes panel (now `cc-notes-pane`).

## D-044 — iPhone layout
Portrait phones (≤ 600 px wide) in the Command Center layout no longer get one
~4,000 px column. Instead (HIG › Tab bars):
- A bottom tab bar: **Click** (Now playing, Prev/Next, switches, counters, click
  engine), **Songs** (setlist, notes/chart), **Groove**, **Practice** (the Practice
  workspace). The tab is remembered. While playing or paused, the other
  workspace's tab is locked, like the workspace switch.
- Start / Pause / Stop with bar and time sits above the tabs on every tab, so the
  transport is always under the thumb; the Play/Stop keys in the panel are hidden
  (Prev/Next stay).
- Slim top bar (POCKET, status, Settings); the tempo display goes full width and
  the knob is hidden (−5…+5, Tap and the number pad set the tempo).
- Groove grid scrolls sideways with the lane names pinned.
Landscape phones keep the two-column layout; the Clean layout is unchanged.

## D-045 — Landscape phone layout
Phones held sideways (landscape, ≤ 500 px tall) showed the iPad's two columns
stacked into a 3,000 px page whose first screen was only the tempo display.
Now, in the Command Center layout:
- **Left rail:** the four tabs (Click, Songs, Groove, Practice) stacked vertically.
- **Right column:** status, Settings, bar and time, Pause, and a tall Start/Stop
  key — always reachable, never scrolling away.
- **Between them:** one scrolling column; the first screen shows the tempo display,
  −5…+5, Tap and the beat lights.
- Settings, the Presets popover and the number pad fill the height between the
  rails (number pad: readout and Cancel/Set left, digits right) so Start/Stop
  stay usable while they are open.
- The brand stays in the page as a visually hidden heading for screen readers.
Portrait phone, iPad and the Clean layout are unchanged.

## D-046 — Custom meters
**Click › Meter › Custom…** opens an editor for any bar the timing core can play:
- **Beats per bar** 1–32 (− / + or tap the number for the number pad); **beat note**
  2, 4, 8, 16 or 32; **grouping** by tapping a beat to start a new group there or join
  it to the one before (the first beat of each group gets the group accent), or by
  picking a suggestion (every beat, the usual one, equal groups, threes first/last,
  every mix of 2s and 3s: 7 → 2+2+3, 3+2+2, 2+3+2); **subdivision** 1–7 in the same
  panel. Changes apply as you make them; while playing they land on the next bar.
- A new beat count starts from the usual grouping; changing the beat note keeps it.
- Tempo counts the beat note (7/16 counts sixteenths; 9/16 and 12/16-type compound bars
  count dotted notes), shown in the panel.
- **A meter is its own id**: `c:7/16:3+2+2` (built-in bars keep their ids; a custom bar
  equal to one is mapped back to it). Songs, routines and grooves hold the id, so they
  need no lookup table and can't point at a deleted meter. **Save to my meters** only
  adds it to the chip row (up to 12; two-tap remove); a meter in use shows on the row
  while it is current. Practice routines use the saved ones.
- Swift: `Meter.identifier`, `Meter(identifier:)` and `Meter.groupingSuggestions`, tested
  with the same cases and order as the web core.

## D-047 — Cross rhythm (polyrhythm layer)
A second click layer that plays `N` evenly spaced notes in the time of `M` tempo beats
(3 over 4, 3 over 2, 5 over 4, 7 over 4, 4 over 3, or any 1–16 over 1–16), on its own
sound and its own mixer channel ("Cross").
- **Model:** the pattern starts again on every bar line; the first note of each cycle is
  accented, the others are normal; "beats" are tempo beats (a dotted quarter in 6/8). 3 over 4
  in 4/4 is three notes a bar; 3 over 2 is a hemiola (six notes a bar, an accent on every
  third); a bar that is not a whole number of cycles ends on a cut-off cycle (7/8 with 3 over 2
  has 11 notes). Restarting each bar keeps it correct under tempo and meter changes.
- **Timing:** `polyEventsIn` (web) and `polyHits` (Swift) work like the groove layer: exact,
  following the tempo, silent in the count-in and gap bars, adjacent windows never repeat or
  skip a note. Same frames in both cores.
- **App:** Click engine and Settings › Click get a Cross rhythm row (Off, five presets, Custom…).
  Custom… opens an editor: notes and beats (steppers or the number pad), the sound (any kit,
  default Agogo: high bell on the cycle's first note), its volume, "Hear two bars". A dot for
  every note in the bar lights under the beat pads. A change while playing lands on the next
  bar line. Saved with songs; not played in Practice.
- Songs saved before the Cross mixer channel existed fill in its default.

## D-048 — Bar-based tempo trainer
The tempo moves a set amount every few bars toward a target, always on a bar line.
- **Settings:** Click engine and Settings › Click get a Tempo trainer row (Off, On, Set up…).
  The editor sets direction (speed up / slow down), BPM per step (1–50), bars per step (1–64),
  the target tempo (number pad), and what happens at the target: **hold**, **stop** (play one
  more block at the target, then stop on a bar line) or **back and forth** (step back to the
  start tempo and forward again). Saved with songs. Not used in Practice (routines have their
  own ladder).
- **Counting:** from the first bar after the count-in, so a 4-bar step plays 4 full bars at
  each tempo. Steps never overshoot the target (or the start, going back).
- **On screen:** the big tempo number changes when the step is heard; a line under the beat
  pads reads "Trainer · +4 BPM in 3 bars", "holding at 160 BPM", "stops in 2 bars" or "turns
  back in 1 bar"; the tempo note announces each new tempo.
- **Start tempo:** the tempo you pressed Start at comes back on Stop, and is what is saved. A
  tempo you set by hand while it runs becomes the new start and the trainer steps on from it.
  Pause keeps the tempo reached; Resume carries on from it with a fresh block of bars.
  Choosing another song ends the run. A target that is not ahead of the start tempo does
  nothing and the summary says why.
- **Both cores:** `trainerNext` (web) and `TempoTrainer.next` (Swift) are the same pure step on
  the current tempo. The web scheduler and `TransportController` apply steps with
  `changingTempo` on the bar line before scheduling past it (earlier clicks never move) and end
  a stop run exactly on its bar line (`trainerStopFrame`, `trainerTick`, a notice).

## D-049 — Backup and restore
Everything POCKET keeps (songs, routines, grooves, meters, settings, practice history, song
notes) lives in this browser's localStorage and two IndexedDB stores (charts, your sounds),
and a browser may clear a site's data. **Settings › Data** adds:
- **Back up:** one JSON file (`pocket-backup-YYYY-MM-DD.json`) with the saved state and, with
  the checkbox on (default), the charts and your own sounds (Base64). Save it to Files, or Share…
  where the browser can share files. Shows what the extras add (count and size) and when you last
  backed up.
- **Restore:** choose a file, read what it holds, then **Add what's missing** (songs, routines,
  grooves, meters, practice sessions, sounds and charts this device lacks; settings stay) or
  **Replace everything** (two taps). A backup without charts and sounds leaves yours untouched.
  Not while the click is playing. Files that aren't a POCKET backup, or are from a newer
  version, are refused with a plain message; the page reloads after a restore and says what happened.
- **Storage:** how much POCKET uses, whether the browser has agreed to keep it, and a button to
  ask (`navigator.storage.persist()`); the Home Screen build also asks on its own at start-up.
The format carries a version so later versions can read older files.
- **claude.ai artifact preview:** the viewer ignores plain download links, so there the backup
  goes through the viewer's own `downloads` save (declared when publishing), which asks the
  viewer to confirm; elsewhere (Home Screen build, a browser tab) it is an ordinary download.
  Declining says "Not saved" and is not an error.

## D-050 — Songs with sections, and setlist play
A song can be played from a **form**: a list of sections, each with a name, bars (1–256), tempo,
an optional **ramp to** a second tempo, meter and subdivision (up to 32 sections).
- **Editing:** Click engine and Settings › Click get a Song form row (Off, On, Edit sections…).
  The editor lists the sections (rename, bars and tempos on the number pad, meter and subdivision
  pickers, move up/down, duplicate, two-tap delete) with the total bars and time; "Add section"
  copies the last one, "Add from current setup" starts from the main screen's tempo and meter.
  Frozen while the click plays.
- **Playing:** the count-in uses the first section's meter and tempo, then the sections run
  in order from the first bar. A ramp changes the tempo a step every beat, from its start tempo on
  the first beat to its end tempo on the last (next section then starts at its own tempo). The big
  tempo, the meter and the beat row follow the section being heard; a line under the beat pads reads
  "Verse · bar 3 of 8 · next: Chorus"; the tempo note announces each new section.
- **While a form is on** the sections set tempo and meter: the tempo keys, tap and arrow keys, the
  meter and subdivision chips and beat accents say so instead of changing things. The tempo trainer
  and Practice step aside. Gap click, swing, cross rhythm and grooves work as usual.
- **Pause and Resume:** Resume starts at the beginning of the section that was playing (with a
  count-in if set); bar numbers stay the song's.
- **When a song ends** (Settings › Click, or the editor): **Stop** (default), **Next song ready**
  (loads the next song in the setlist and waits) or **Play next song** (loads it and starts it with
  its count-in; a song without sections is a plain click and plays on). The end of the setlist stops.
  Choosing another song while one plays ends the run.
- Saved with songs (`formOn`, `formSections`); the setlist shows "· 3 sections"; the start tempo is
  restored on Stop like the tempo trainer's.
- **Both cores:** `formSegments` / `formStarts` / `formPlan` (web) and `SongForm` / `FormSection`
  (Swift) build the same segments; `TransportController` plays a form, ends the song on its last bar
  (`songEndFrame`, `songTick`), reports the section and tempo being played, ignores tempo and pattern
  changes, and resumes from the section.

## D-051 — Timing feedback from the microphone
POCKET can listen while you play and tell you how you sat against the click.
- **Detection (`src/onset.js`):** a dependency-free onset detector: the signal is high-passed,
  its energy per ~0.7 ms hop is compared with a slowly following noise floor (smoothed, so mains
  hum does not look like strokes) and with the hops just before it; a stroke is reported at the
  first hop that jumps, its strength is the peak in the next ~3 ms, strokes inside 60 ms count as
  one, and the first 300 ms after the microphone opens are ignored. It runs inside an
  **AudioWorklet** (the same source as text), or on the page thread in a ScriptProcessor where
  worklets are unavailable. Tested with synthetic recordings: within 2 ms, soft and loud strokes,
  80 ms apart, over background noise, hum and silence, three sensitivities, 44.1 and 48 kHz.
- **Matching (`src/feedback.js`):** each stroke is matched to the nearest note of the click's full
  grid, including beats you silenced, subdivisions and silent (gap) bars, within 45% of the distance
  to the neighbouring note (at most 200 ms); two strokes for one note leave the closer and an
  "extra"; the count-in is skipped. Offsets are positive when late.
- **Reading it:** a live needle under the beat pads (last offset, average of 8, spread of 16, hit
  count; green within 15 ms, amber 30, red beyond, always with words too). When you stop, a
  report: where you sit ("a touch behind the click"), spread ("tight, ±9 ms"), the share within
  20 and 30 ms, speeding up or slowing down (ms per bar from a fitted line), a histogram that widens
  to ±300 ms when most strokes are outside ±100, an average offset for every bar with silent bars
  shaded, and for gap-click runs how far you slid through each silent stretch and how much you moved
  when the click returned. The last 20 runs of 8 hits or more are kept with their numbers.
- **Delay:** the time between the click being scheduled and the stroke reaching the program
  (output delay plus input delay) is measured by Calibrate, which plays 8 clicks from the speaker and
  takes the median delay, or typed in; it is taken off every stroke. Bluetooth headphones add a lot
  and need their own value. Without it numbers carry a constant offset and the report says so.
- **Click through headphones or speaker:** with the speaker the microphone also hears the click, so
  a faint stroke right on a click (weaker than 2.2 times the echo measured in calibration) is ignored;
  play louder than the click so hits count.
- **Privacy and permission:** audio is analysed in the page and never stored or sent; only offsets are
  kept. The raw microphone is requested (no echo cancelling, noise suppression or levelling, which
  would blur strokes) when Listen is turned on or at Start. The audio session is set to play-and-record
  while the microphone is open.
- **Where it works:** a normal browser tab or the Home Screen app. The claude.ai artifact preview may
  forbid the microphone to the page; POCKET then says so and the click carries on.
- **Not done:** Swift port (the native app will capture with AVAudioEngine and can reuse the same
  detector and statistics), listening in the cross rhythm or groove layers, per-hand detection.

## D-052 — Practice progress
**Progress…** (the Practice view, and Settings › Data) shows what the practice data already kept
says about how you are doing:
- **Time:** every run in either workspace adds its playing time to today's total (credited when you
  pause or stop, and every 15 s while playing), kept per local calendar day for the last 400 days.
  The headline is the last 7 days against the 7 before, a **weekly goal** (off, 1, 2, 3 or 5 hours),
  and the **streak** of days in a row with at least a minute of playing (not broken until today is
  over; best streak kept). A 14-day bar chart (today highlighted, a dashed line for the daily share
  of the goal) has its numbers written under it for screen readers.
- **Clean tempo:** for each Practice routine, the tempo you marked as clean in each saved session,
  as a line over time with first, latest, best and the change in words.
- **Timing:** the average offset and spread of each timing-feedback run, with the ±20 ms pocket
  shaded, and the last five runs summarised.
- **Caps raised:** saved routine sessions 20 → 200 and timing runs 20 → 100 (small records), so
  there is something to chart. Backups merge practice days (the larger total per day, so merging
  twice changes nothing), sessions and timing runs.
- The pure date, streak and series logic is in `src/progress.js` (tested with fixed dates, month and
  year ends and daylight-saving changes). Panels no longer squash their contents: the Progress charts
  exposed that every scrolling panel let its children shrink; they now keep their size and scroll.

## D-053 — Starting instantly
Measured in a desktop browser (time from the tap to the moment the first click is due to sound,
not counting the device's own output delay): repeat presses took 121–136 ms (120 ms of it was a
fixed safety delay; the code itself needs 1–16 ms) and the first press 145–177 ms (engine wake-up,
click build, silent-mode track). On an iPad the engine and the silent-mode track take longer, and
a touch only registered when the finger lifted. Changes:
- **Short delay when everything is awake:** 40 ms instead of 120 ms when the audio engine is running,
  the silent-mode track is playing and (if Listen is on) the microphone is open; the longer delay
  stays for a cold start. Decided before any waiting. 25 rapid start/stop cycles dropped no clicks.
- **The first touch warms everything:** the first touch anywhere builds the audio engine, the click
  sound (and the cross-rhythm and groove sounds if they are on); the gestures browsers accept
  (touch released, key, click) resume the engine, start the silent-mode track and, if Listen is on,
  open the microphone. So even the first press of Play is warm.
- **Keep audio ready** (Settings › iPad, on by default): the silent-mode track keeps playing between
  runs so Start never waits for it, and everything lets go 3 minutes after the last touch, or at once
  when you leave the app or turn the setting off. The cost: while ready, POCKET holds the iPad's audio
  session, so music in another app pauses. With it off, behaviour is as before (the track starts at
  Start and stops at Stop).
- **React on touch, not release:** Play and the bottom Start bar act the moment they are touched when
  everything is awake (saves the time a finger stays down, typically 60–150 ms); when it is not awake,
  or from the keyboard, they act on the click as before. The click that follows a touch is not a second
  press. These two keys have `touch-action: none` so a drag on them cannot scroll the page.
- **Instant look:** the key looks pressed straight away, before audio is up.
- **What is left:** the count-in (one bar by default: 2 s at 120 BPM; set Count-in to Off or "First
  start only"), the device's output delay, and above all **Bluetooth headphones** (typically 150–250 ms,
  nothing an app can remove); use wired headphones or the speaker for the tightest feel.

## D-054 — Start latency toward 10 ms
Warm start delay 40 → 8 ms; the first scheduling pass may play a click up to 30 ms late instead of dropping it (Web Audio plays past-time starts at once). Test tab shows "Last start: tap to click". Desktop Chromium: tap → click due ≈ 9 ms (was 41). Not included: touchscreen sensing (~8–16 ms) and device output buffer (iOS ~10–25 ms; Bluetooth 150–250 ms). Below ~20 ms total on iPad likely needs native AVAudioEngine. Unverified on iPad.
