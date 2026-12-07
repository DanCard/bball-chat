# 2026-12-07 — Resume-from-sleep offline caching and diagnostic logging

Session recap: after resuming from suspend, the basketball panel widget stopped showing counts because an immediate offline poll wiped the cache. Added cache preservation, short post-resume retries, fetch timeouts, structured diagnostic logging, and fixed a leftover click-path bug from the repo rename.

## Root Cause

1. At `11:27:01`, the machine resumed from `systemd-suspend.service` and `bball-poller.timer` immediately triggered `bball-poller --once` while Wi-Fi/DNS was still coming back up (connectivity returned ~5s later at `11:27:06`).
2. Both spaces failed with `fetch failed`. `bin/bball-poller` did not read prior `status.json`: it unconditionally overwrote `~/.cache/bball-chat/status.json` with `active_call: null` and a fresh `updated_at`, then ran `lib/render_image.py`, replacing the `11` / `4` counts with the idle basketball icon ("No active game call found") until the next 90s timer tick succeeded at `11:28:37`.
3. `lib/format.js` still hardcoded `~/projects/bball-chat/bin/bball` (nonexistent after the `bball-chat` → `ball-chat` rename), so clicking the panel widget failed.
4. Poller logs only printed `err.message` (`fetch failed`) without `err.cause` (e.g. `EAI_AGAIN`), suppressed renderer output (`stdio: 'ignore'`), and logged `"Status updated successfully."` even when every space failed.

## Changes Made

- **Cache preservation & fast post-resume retry (`lib/poller.js`, `bin/bball-poller`):**
  - Extracted testable `runPoll()` into `lib/poller.js`.
  - Loads prior `status.json` before polling and preserves each space's cached `active_call`, `last_success_at`, and top-level `updated_at` on transient errors (recording `stale: true`, `error`, `error_code`, `error_at`, and `last_attempt_at`).
  - Retries only spaces that failed with transient (non-auth) errors using short backoff (`3s`, `6s`, `12s`) so counts refresh within seconds of network recovery instead of waiting for the 90s timer. Auth errors (`401` / `invalid_grant`) fail immediately without retrying.
  - Added `AbortSignal.timeout` (`15s` for messages and token refresh, `10s` for reactions/members) in `lib/chat.js` and `lib/auth.js` so stale post-sleep sockets cannot hang.
- **Resilient rendering & offline visibility (`lib/render_image.py`, `lib/format.js`, `bin/bball`):**
  - Brief offline blips (< 30 min, such as suspend/resume) keep cached counts in full colors; outages > 30 min dim stale counts to `#888888`. Unreadable/corrupt `status.json` preserves existing `widget*.png` rather than overwriting them with idle icons.
  - Fixed `--no-refresh` positional argument parsing in `lib/render_image.py`.
  - Tooltip (`lib/format.js`) and `bball status` (`bin/bball`) display an offline/cached warning banner with error details plus both `Last updated` and `Last attempt`.
  - Fixed `<click>` in `lib/format.js` to derive `bin/bball` from `import.meta.url` (`~/projects/ball-chat/bin/bball`).
- **Structured diagnostic logging (`lib/logger.js`, `bin/bball-poller`, `lib/render_image.py`, `bin/bball-genmon`, `bin/bball`):**
  - Added rotating log file `~/.cache/bball-chat/bball.log` (512 KB → `bball.log.1`) with local ISO-8601 timestamps; poller also echoes to stdout/stderr for `journald`.
  - Logs poll start with cache age and sleep/resume gap detection (`prev_attempt_gap=...s (possible sleep/resume)`), per-space latency and full `err.cause` codes/hostnames (`EAI_AGAIN`, `ENETUNREACH`, timeouts), retry schedules, cache preservation decisions, renderer outputs/warnings (`gdbus` failures), and `bball-genmon` anomalies (zero disk writes on healthy presenter runs).
  - Added `bball logs [N]` CLI subcommand.
- **Tests & Docs (`test/poller.test.js`, `test/test_render_image.py`, `AGENTS.md`, `ARCHITECTURE.md`):**
  - Added JS tests for offline cache preservation, post-resume retry recovery, partial outages, non-retried auth errors, error cause formatting, log rotation, offline tooltips, and click binary resolution.
  - Added Python renderer tests for short-blip vs >30 min stale dimming, corrupt `status.json` image preservation, and render logging.
  - Updated `AGENTS.md` and `ARCHITECTURE.md` with offline caching, retry, and logging behavior.

## Verification

- `npm test`: **40/40** JS tests and **14/14** Python renderer tests passed.
- Live verification with `bin/bball-poller --once`, `bin/bball status`, `bin/bball-genmon`, and `bin/bball logs 15`: confirmed structured logs in `~/.cache/bball-chat/bball.log`, valid `<click>/home/dcar/projects/ball-chat/bin/bball toggle</click>`, and visually inspected the live XFCE panel screenshot showing `10` / `4` rendered cleanly.
