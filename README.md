# Summit

A personal running and performance platform. Summit imports your own Garmin Connect history through Garmin's official Personal API, keeps it in a local database, and analyses it: what is improving, what is slipping, what limits you, and what to do next.

Everything runs on your computer. Nothing is sent anywhere except the requests to Garmin and Hevy that fetch your data, and, only if you enable the AI coach, the computed evidence pack sent to Anthropic.

## Run

Requires Node.js 24 or newer. No other runtime or database to install.

```sh
npm install
npm run dev      # development: API server on 127.0.0.1:8765 + Vite on http://127.0.0.1:5173
npm start        # production: builds, then serves the app and API on http://127.0.0.1:8765
npm run sync     # pull new Garmin data from the command line (works while the app runs)
npm run sync -- full   # full history, resumable
npm run analyze  # re-run post-processing on everything stored
```

Without any configuration Summit opens on demo data (synthetic, clearly labelled). As soon as the database holds personal data it shows that instead; you can switch either way in Settings.

## Hosting it on another computer

To run Summit always-on (for example on an old laptop with EndeavourOS) and open it from your phone and PC through Tailscale with a password, see [deploy/README.md](deploy/README.md).

## Configuration

Copy `.env.example` to `.env` and fill in what you have. `.env` is git-ignored, read only by the server, and never reaches the browser.

| Variable | Needed for | Notes |
| --- | --- | --- |
| `GARMIN_PERSONAL_API_KEY` | Garmin sync | See below |
| `HEVY_API_KEY` | Hevy API sync | Optional; Hevy Pro only. CSV import works without it |
| `ANTHROPIC_API_KEY` | AI coach, AI activity analysis | Optional; the rule-based coach works without it |
| `SUMMIT_COACH_MODEL` | | Default `claude-opus-5-5` |
| `SUMMIT_TIMEZONE` | | Default: your Garmin profile's zone, then the computer's |
| `SUMMIT_AUTO_SYNC_HOURS` | | Default 6; 0 disables automatic sync |
| `GARMIN_PERSONAL_API_BASE_URL` | | `https://personal.connectapi.garmin.cn` for Garmin China |
| `SUMMIT_DATA_DIR`, `SUMMIT_PORT` | | Default `.summit` and 8765 |

### Garmin

1. Sign in to Garmin Connect on the web and open **Settings → Personal API Key** (`https://connect.garmin.com/app/settings/personalApiToken`).
2. **Create Key**, accept the terms, choose an expiry (30 days to one year), copy the key. Garmin shows it once.
3. Put it in `.env` as `GARMIN_PERSONAL_API_KEY=` and restart Summit.

The first sync starts by itself and imports your full history. After that Summit syncs every few hours while it is running, and **Settings → Sync now** does it on demand. **Import full history** re-walks everything, optionally with an earlier start date for health data.

How it works: the key is exchanged for a 24-hour access token (`POST /personalapitoken-service/personal-api/personal-api-key/token`); Garmin has no refresh tokens, so Summit requests a new token when the current one is within an hour of expiry or is rejected. When the key itself expires, Settings shows "Key rejected": create a new key and update `.env`.

What a sync fetches: profile and heart-rate zones; all activity summaries; for each activity, its detail and original FIT file (kept untouched in `.summit/fit`); daily summaries, sleep, HRV, weight and VO2 max in 28-day windows. Every step is idempotent: activities are keyed by Garmin's activity ID, so nothing is duplicated, and a run stopped by a rate limit or a closed laptop continues where it left off. Summit honours Garmin's `Retry-After`, or waits 15 minutes.

### Hevy

- **API (Hevy Pro):** create a key at `https://hevy.com/settings?developer`, set `HEVY_API_KEY`, restart, then **Settings → Sync Hevy**. Later syncs fetch only changes.
- **CSV (any account):** in the Hevy app, Profile → Settings → Export & Import Data → Export Workouts. In Summit, **Settings → Import CSV export**. Re-importing the same file adds nothing, and a workout already synced from the API is not duplicated.

Muscle groups come from Hevy's exercise library over the API; for CSV imports Summit infers them from exercise names and marks them as inferred.

## Analysis (post-processing)

After every sync, Hevy import and plan change, the server runs Summit's analysis over everything stored and keeps the results in the `analyses` table (`server/analysis/pipeline.ts`). Only changed inputs are recomputed.

- **Every run** (`src/analytics/report.ts`): every recorded metric compared with your comparable earlier runs (same type, distance within ±25%, previous 180 days) as a percentile and trend; heart rate expected at that speed from your recent easy runs; your recovery and load going into the run; within-run drift, fade and form change from the FIT file; conclusions and what to focus on next time, each with its supporting numbers.
- **Recovery** (`src/analytics/recovery.ts`): daily readiness from overnight HRV, resting heart rate, sleep and Body Battery against your own 60-day baseline (rules stated in the app); how many days your HRV and resting heart rate actually take to recover after each kind of session; relationships between sleep, stress, load and recovery in your own data (reported only when n ≥ 20 and |r| ≥ 0.25).
- **Where you are and what next** (`src/analytics/state.ts`): a summary, the next session with its reasons (it can override a planned hard session when recovery says easy), your top three priorities with "do this instead" and why, what you do versus evidence-based targets, key metrics against the previous 28 days with 12-month trends, and the change in heart rate at the same easy pace over 6 months (a regression on speed and date, reported only when statistically clear).

The app shows these in Overview, Activities (each run's verdict), Recovery and Plan; every recommendation has a "Why?" panel with what you do now, what to do instead, why, the data behind it and how progress is measured.

### Coaching programme (the Marathon page)

The same pipeline then runs, in order:

1. **Validation** (`src/analytics/quality.ts`): duplicates, missing vs zero values, units, timestamps and impossible values. Stored records are never changed; analysis uses cleaned copies. The report is under Performance → Definitions & data quality.
2. **Fitness assessment** (`src/analytics/assessment.ts`): volume, frequency, paces, threshold, VDOT, heart-rate zones and their reliability, aerobic efficiency, mechanics at the same speed, load, recovery and strength, each with a certainty level, plus what is missing and a benchmark test when estimates rest on training splits.
3. **Programme** (`src/analytics/programme.ts`): a roadmap of phases (rebuild, aerobic base, 5K speed, 10K threshold, half-marathon endurance, marathon base, marathon-specific, taper) chosen from the assessment. Each phase has exit criteria judged on your data; it ends when they are met, is extended when they are not, and restarts as a rebuild after a break of 14 days or more. Every sync re-evaluates the plan (keep, progress, reduce, add recovery, change the next session, adjust volume, extend, new phase, pause, resume) and writes this week's and next week's sessions (warm-up, main set, recoveries, cool-down, pace and heart-rate targets, purpose) into the Plan calendar. Sessions you planned yourself are kept and planned around; a coach session you move becomes your own.
4. **Insights and reports** (`src/analytics/insights.ts`): insights are tracked as new, continuing, improving, worsening, resolved or inconclusive; daily, weekly, monthly and block reports list what changed.

Every metric has one definition and calculation in `src/analytics/definitions.ts` (also shown in the app). The coach (`src/analytics/coachEngine.ts`, `server/coach.ts`) recognises the kind of question (daily advice, weekly or monthly review, block evaluation, marathon progression, activity, recovery, plateau, mechanics, volume), builds an evidence pack for it, answers in six parts and remembers its recommendations and whether you accepted or rejected them. With `ANTHROPIC_API_KEY`, Claude writes the answer from the same evidence pack.

## What comes from where

Settings lists every metric with its source. In short:

- **Garmin Personal API:** distance, times, pace, heart rate, time in zones, cadence, stride length, ground contact time and balance, vertical oscillation and ratio, running power, elevation, calories, Training Effect, exercise load, per-run VO2 max, fastest splits; resting heart rate, HRV and HRV status, sleep, Body Battery, stress, respiration, SpO2, steps, weight.
- **FIT file:** laps, and pace, heart rate, cadence, power, stride, elevation and GPS throughout each run.
- **Summit calculations (always labelled):** run type, kilometre splits, heart-rate drift and decoupling, form change within a run, training-load averages and fitness/fatigue/form, recovery score, race estimates, scorecard.
- **Not available** through the Personal API, and shown as unavailable: Garmin Training Status, Training Readiness, Acute Load and Load Focus, Recovery Time, Race Predictions, Performance Condition.

Missing measurements are stored as null and shown as "—" or "not recorded", never as zero.

## Data and reliability

SQLite database at `.summit/summit.db` (Node's built-in driver), in three layers so calculations can be improved without losing source data:

- **raw:** every Garmin and Hevy payload exactly as received, plus the original FIT files;
- **normalized:** activities, laps and streams, daily metrics, strength workouts and sets, derived from raw;
- **user and derived:** planned workouts, recommendation history, coach conversations, AI cache.

Changing a mapping in `server/garmin/normalize.ts` and bumping `NORMALIZER_VERSION` re-derives the normalized layer from stored raw data on the next start, without contacting Garmin. Bumping `FIT_PARSER_VERSION` re-parses stored FIT files. Schema changes are numbered migrations in `server/db.ts`; before migrating an existing database Summit writes a copy next to it.

**Backup:** `npm run backup` (or the button in Settings) writes a consistent copy to `.summit/backups`. To back up everything, copy the whole `.summit` folder. To restore, stop Summit and put the copy back as `.summit/summit.db`.

**Security:** the server listens on 127.0.0.1 only and rejects requests that are not same-origin from this machine. Keys and tokens are never logged, never in API responses, never in the browser. Error messages never include upstream response bodies.

**Previous connector:** if `.summit/snapshot.json` from Summit's earlier (unofficial, password-based) connector exists, it is imported once so your history is not lost. Those records are marked "summary only" and are replaced as the official sync reaches them. The Python bridge and `.env.garmin` are no longer used; you can delete `.env.garmin`, `.venv` and `.summit/tokens`.

## Checks

```sh
npm test         # 11 analytics tests + 7 backend tests
npm run lint
npm run build    # type-checks app and server, then builds
```

Backend tests run the real sync, database and HTTP code against in-process fakes of the Garmin and Hevy APIs built from their published specifications. They cover token exchange and renewal, pagination, deduplication, FIT parsing, rate limits, expired keys and access control. They do not, and cannot, prove behaviour against Garmin's live service.

## Layout

```
server/            local API: config, database, Garmin client/normalize/fit/sync, Hevy, coach
src/analytics/     pure calculations shared by every page (and their definitions)
src/data/          data providers (demo, personal), API client, shared record types
src/pages/         one file per page
src/components/    chart, range filter, panels
scripts/           tests, demo-data generator, dev and backup scripts
```

`npm run generate:demo` regenerates the synthetic demo dataset.
