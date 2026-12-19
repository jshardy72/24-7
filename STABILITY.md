# Stability hardening — 24/7 Rides

This build fixes the root causes behind the crashes, hangs, and repeated manual fixes.
No application features or business rules were changed.

## 1. Server crash on startup (fixed)

**Cause:** `better-sqlite3@13.x` requires Node 22+, but the app runs on Node 20. Loading the
native SQLite binding on Node 20 segfaulted the whole process instantly (exit code 139,
no error message), which looked like the server "randomly not starting."

**Fix:** pinned `better-sqlite3` to `^12.4.1`, which supports Node 20, 22, 23 and 24.
Verified the database opens and queries work on Node 20.

## 2. `npm install` failed (fixed)

**Cause:** `esbuild@^0.25` conflicted with Vite 8's required `esbuild@^0.27 || ^0.28`, so a
clean install aborted with `ERESOLVE` unless you knew to pass `--legacy-peer-deps`.

**Fix:** moved `esbuild` to `^0.28.0`, regenerated `package-lock.json`, and verified a clean
`npm install` with no flags. Also added `"engines": { "node": ">=20.19" }`.

## 3. Requests could hang forever (fixed)

**Cause:** 21 route handlers are `async`, but Express 4 does not catch rejected promises from
async handlers. Any thrown error left the request open with no response — the classic
"button spins forever" glitch — and surfaced as an unhandled rejection.

**Fix:** every route handler is now wrapped so thrown errors and rejected promises are passed
to a global error handler. Errors now return a clean JSON response with the right status code
instead of hanging.

## 4. Database corruption on restart (fixed)

**Cause:** there was no graceful shutdown. A deploy, container restart, or `Ctrl+C` could kill
the process mid-write, leaving SQLite inconsistent. The archived
`data/rideshare.db.corrupt-*` file is evidence this already happened.

**Fix:** added `SIGTERM`/`SIGINT` handling that stops accepting connections, closes WebSocket
clients, checkpoints the WAL, flushes the JSON mirrors, and closes SQLite cleanly before exit.
Verified `PRAGMA integrity_check` returns `ok` after a shutdown.

## 5. Silent failures (fixed)

**Fix:** added process-level guards for `uncaughtException` and `unhandledRejection` that log the
error instead of letting the process die with no trace, plus an API-level 404 that returns JSON
(previously unknown API paths fell through to the HTML app shell, which broke JSON parsing on the
client).

## Verification performed

- Clean `npm install` succeeds with no flags.
- `npx tsc --noEmit` passes with zero errors.
- `vite build` completes successfully.
- Production server boots, serves the app, and returns `/api/state` in ~5 ms.
- Rider, Driver, and Admin sign-in screens all render with zero client-side JS errors.
- Invalid JSON returns HTTP 400; unknown API routes return JSON 404.
- Graceful shutdown completes and leaves the database integrity check `ok`.
- Dev mode (`npm run dev`) also boots and serves.

## How to run

```bash
npm install
npm run check     # typecheck + production build
npm start         # production server (NODE_ENV=production)
```

Use a current Node LTS (20.19+ or 22+). Keep `data/` backed up; the app also mirrors scheduled
rides and rider profiles to JSON automatically.
