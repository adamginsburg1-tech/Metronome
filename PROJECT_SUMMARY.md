# POCKET: project summary (as of 2026-12-09)

**What it is.** POCKET is an offline-first metronome and practice tool for a percussionist, aimed at the iPad (works on iPhone too), inspired by Master Click. It is built as a **web app** (single HTML file / installable PWA) plus a **Swift timing core** that a future native iPad app will use. The plan lives in `Docs/POCKET_Master_Plan.pdf`.

## Where things are
- **Folder:** `/home/user/Metronome` (an ephemeral cloud container; GitHub is the durable copy).
- **GitHub:** https://github.com/adamginsburg1-tech/Metronome. The only branch is `claude/funny-hopper-erld0q` (everything is pushed; latest commit `6966e81`). No PRs have been opened; none unless asked.
- **Live preview:** private claude.ai artifact https://claude.ai/artifact/LA38eLZUbdxEpxorW2GT9u (version 39, published from `web/dist/artifact.html` with the `downloads` capability).
- **Layout:** `web/src/` (`app.js` UI and audio engine, `timing.js` timing core, `sounds.js`, `onset.js` mic detector, `feedback.js` timing statistics, `progress.js`, `body.html`, `styles.css`), `web/test/` (Node tests), `web/samples/` (CC0 VCSL click and drum samples, `CREDITS.md`), `web/build.mjs`, `Domain/` (Swift: Timing, Transport, MIDI), `Tests/DomainTests/`, `Docs/` (BACKLOG, DECISIONS D-001…D-052, TEST_RESULTS, UX, DESIGN, HIG_REVIEW), `.github/workflows/` (tests.yml, pages.yml).

## How to run
- **Build web:** `cd web && node build.mjs` → `web/dist/artifact.html` (~5 MB, everything inlined) and `web/dist/site/` (PWA with service worker). Serve locally: `python3 -m http.server 8765 -d web/dist/site`.
- **Web tests:** `cd web && node --test test/*.test.js` (101 pass).
- **Swift tests:** `swift test` (113 pass). On Linux without Swift: start `dockerd` in the background, then `docker run --rm -v "$PWD":/src -w /src swift:6.0-noble swift test`.
- **CI:** GitHub Actions runs both on every push (green). **Samples:** `node web/tools/build-samples.mjs <raw-dir>` (raw recordings are not in the repo).
- **Publish the preview:** Artifact tool with `file_path` `web/dist/artifact.html`, `url` as above, `capabilities {"downloads": true}`.

## Done (all in web and, where noted, Swift)
Click with exact rational timing (tempo 20–300, tap, nudge, count-in, accents, subdivisions 1–7, swing, gap click, queued changes on beat or bar) · built-in and **custom meters** with groupings (Swift too) · songs/setlist with notes and **PDF charts** · **song sections** with tempo ramps and setlist play (Swift too) · **tempo trainer** (Swift too) · **cross rhythm / polyrhythm layer** (Swift too) · grooves and mixer · recorded and synthesized kits, own imported sounds · Practice routines (ladders, subdivisions) · **backup/restore** · **practice progress** (minutes, streak, goal, clean-tempo and timing trends) · **mic timing feedback** (onset detector, live needle, report, calibration; web only) · MIDI pedal logic and transport state machine (Swift only) · dense "Command Center" layout (default) and Clean, iPhone portrait and landscape layouts · accessibility pass (axe clean) · offline PWA.

## Planned
- **Native iPad app** (Xcode, AVAudioEngine, Core MIDI, PDFKit/PencilKit, Watch/Link): waits on the interruptions check below.
- **Web ideas, in my order:** tempo scale for song forms (tempo keys are blocked while a form is on), section repeat counts, rudiments with sticking lights, practice-session builder, spoken counting, random meter/tempo challenges, share one song as a file/QR, Swift port of the mic detector and statistics.

## Open problems and things only the owner can do
- **iPad interruptions check** (calls, alarms, headphones) is undone; it decides web-first vs native (D-008). **Nothing has been tried on a real iPad:** audio, charts, imported sounds, share sheet, layouts.
- **GitHub Pages is not enabled** (Settings → Pages → Source: GitHub Actions). The workflow is ready; once on, every push deploys to https://adamginsburg1-tech.github.io/Metronome/. Needed for the microphone, because the claude.ai preview may forbid it.
- **Mic timing feedback is only tested with a simulated microphone** (real input delay, noise, Safari AudioWorklet, play-and-record volume, Bluetooth are unknown).
- Owner choices still open: kick sound (Kit vs Concert), default click sound.
- A duplicate artifact was created by mistake (https://claude.ai/artifact/WNpm9sGPWcoHpRvu7utXKF); the owner was asked whether to delete it and has not answered.
- The Playwright browser test scripts lived only in the session scratchpad and are **not in the repo**; behaviour is covered by the Node and Swift tests plus notes in `Docs/TEST_RESULTS.md`.
- Swift runs only on Linux in CI; no Xcode project exists yet (needs a Mac). Mic listening does not cover cross-rhythm or groove layers.

## Working agreements
Commit and push only to `claude/funny-hopper-erld0q`, with the attribution trailers requested in the session; no model names in repo files; update `Docs/DECISIONS.md`, `BACKLOG.md` and `TEST_RESULTS.md` with each feature; every feature gets tests, an accessibility check, and fits iPad, iPhone portrait and landscape. This environment's network allowlist includes `shannonforrest.com`, `theonlinemetronome.com` and `medium.com`, but the web-fetch tool could not read the last two.
