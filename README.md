# Workout Log

A voice-first, offline workout log you install on your phone. Say what you did:

> “bench 135 for 8 then 6 more at 95” → **one drop set**, `8 × 135 → 6 × 95 lb`

It works out the sets, reps, drop sets, rest-pause and cluster sets, supersets, timed and cardio sets, rest, RPE and tempo. Everything is stored on your device, and nothing needs a server.

## Features

- **Speak or type.** An on-device parser handles:
  - **Straight sets:** `3x8 at 185`
  - **Drop sets:** `10 at 100 then 5 more at 50`
  - **Rest-pause:** `8 at 185, 15 seconds, 3 more`
  - **Supersets:** `superset curls 3x12 at 30 and pushdowns 3x12 at 50`
  - **Backdating:** `ran 3 miles in 27 minutes yesterday`
  - **Follow-ups:** `same weight 8 reps`, `add 10 pounds`, `make that 9`, `undo`
  - **Rest:** `rested 2 minutes`, `set rest timer to 90 seconds`
  - **Timers:** `start a 60 second plank timer`, `time this set`
  - **Metrics:** `RPE 8`, `tempo 3-1-1`
- **Preview before saving** (default), or Instant-Log with Undo (in Settings).
- **Timers based on the wall clock**, so they survive locking your phone or reloading:
  - The workout clock.
  - An auto rest countdown that beeps at 0:00 and keeps counting into overtime.
  - A stopwatch and countdowns with a "get ready" lead-in.
  - A 10–20s pause timer for use within a set.
- **Four views:**
  - **Log:** last-time ghost line, PR badges, superset rails, drop-set step graphic, rest pills.
  - **History:** 6-month heatmap and streaks.
  - **Progress:** charts with a plain-English headline.
  - **Table:** column picker, filters, copy and CSV export.
- **Custom metrics** (per workout, exercise, set or segment). They show up in the editor, the Table, Progress and the parser. Old entries show blank, never 0.
- **One-tap backup and restore** of everything as JSON. Your AI key is left out of backups.
- **Optional AI cleanup** (Anthropic Claude or any OpenAI-compatible endpoint). It only re-reads entries the parser was unsure about, and it never touches sets you've checked yourself.

## Run it on your desktop

There's no build step. Serve the folder with any static server:

```bash
cd workout-log
```

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. Chrome and Edge give the full experience: voice input, install, and offline. Safari and Firefox also work, but Firefox has no voice input, so type or use OS dictation.

To test offline: load the page once, then go to DevTools → Application → Service Workers → tick **Offline**, and reload.

### Tests

```bash
npm test
```

This runs the parser test suite (Node 20+, no dependencies).

## Run it on your phone

Microphone access, installing, and offline mode all need **HTTPS** (or `localhost`). The plain LAN URL (`http://192.168.x.x:8000`) loads the app, but voice and offline won't work there. Pick one of these options:

1. **GitHub Pages (easiest):** push to GitHub. The included workflow (`.github/workflows/pages.yml`) runs the tests and publishes the site. In the repo, go to **Settings → Pages → Source: GitHub Actions** once. Then open `https://<you>.github.io/<repo>/` on your phone.
2. **Android over USB:** plug the phone in, open `chrome://inspect/#devices` on your desktop Chrome, and enable **Port forwarding** `8000 → localhost:8000`. On the phone, open `http://localhost:8000`, which counts as secure.
3. **A tunnel:** for example, `npx localtunnel --port 8000` or `cloudflared tunnel --url http://localhost:8000` gives you a temporary HTTPS URL.

To **install** it:
- **iPhone:** in Safari, tap Share → **Add to Home Screen**.
- **Android:** in Chrome, open the ⋮ menu → **Install app**.

After the first load, the app works fully offline.

**About voice privacy:**
- Chrome's built-in speech recognition sends audio to Google, and it needs a connection.
- Safari on iOS can recognise speech on the device.
- Your keyboard's dictation mic always works, offline too. Tap the text box and dictate.
- Speech engines sit behind a small adapter (`js/speech.js`), so an on-device engine can be added later.

## How the data is stored

Data lives in IndexedDB, in four tiers:

| Tier | Key fields |
|---|---|
| Workout | `startedAt`, `endedAt`, `title`, `notes`, `customMetrics` |
| ExerciseBlock | `workoutId`, `exerciseId`, `order`, `groupId`, `groupType` (none / superset / circuit), `customMetrics` |
| Set | `blockId`, `order`, `setType`, `targetRestSec`, `loggedRestSec`, `completedAt`, `rawTranscript`, `parseStatus`, `customMetrics`, `segments[]` |
| SetSegment | `reps`, `load`, `loadUnit` (lb / kg / bw / bw+ / band), `durationSec`, `distance`, `distanceUnit`, `intraSetPauseSec` |

- Every record has `id` (UUID), `createdAt`, `updatedAt`, `schemaVersion` and `parseStatus`. The statuses are `parsed_local`, `pending_cleanup`, `cleaned_ai` and `user_verified`.
- Edits merge into the stored record, so fields this version doesn't know about are kept.
- Totals, PRs and charts are computed from these records and never stored. New fields and metrics therefore need no migration.

## Project layout

```
index.html, css/styles.css, manifest.webmanifest, sw.js, icons/, fonts/ (Barlow Condensed, OFL)
js/app.js       shell, routing, bottom dock, voice, preview, timer loop
js/views.js     Log / History / Progress / Table
js/editors.js   set, exercise, workout, timer, metric and settings sheets
js/parser.js    offline natural-language parser (pure, tested)
js/actions.js   every data change (commit parse, timers, edits, restore)
js/store.js     IndexedDB mirror, atomic undoable mutations
js/stats.js     volume, est. 1RM (Epley), PRs, null-safe metric aggregation
js/timers.js    wall-clock timer engine
js/ai.js        optional AI cleanup (Anthropic / OpenAI-compatible)
js/demo.js      first-open demo data + default RPE/Tempo metrics
```

When you change files, bump `VERSION` in `sw.js` so installed copies pick up the update.
