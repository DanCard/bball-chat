# 2026-11-30 — Parallel game calls and repo rename

Session recap: the widget showed the wrong one of two parallel Garfield calls,
and the panel/poller broke after the repo was renamed `bball-chat` → `ball-chat`.

## 1. Later parallel call was shown instead of the earlier one — committed `ba0a3eb`

**Symptom:** MTV had two calls: the regular "Game call for Tuesday, December 1st,
1145a-115p @GARfield" (8 RSVPs) and wesley's
"As mentioned, I can't make tmrw/Tue, so issuing a parallel game call for Wed, Dec 2,
1145a-115p @GARfield" (1 RSVP). The widget showed the Wednesday call.

**Cause:** `selectGameCall()` in `lib/chat.js` already picks the soonest game that
hasn't ended, so selection was fine. The parsing was wrong: `getGameEndDate()` in
`lib/game_time.js` checked `today` / `tomorrow|tmrw` *before* explicit dates, so
"can't make tmrw" dated the Wednesday call as Tue Dec 1. Both calls then looked like
Tuesday games, and the newer one won. Its `expires_at` was also a day early
(`2026-12-01T23:15Z`), so it would have disappeared before its game.

**Fix (`lib/game_time.js`):**
- Date order is now: month-day ("Dec 2") → slash ("12/2") → today/tomorrow →
  day-of-week. Relative words are often context about the sender, not the game date.
- Month-day matching accepts ordinals ("December 1st", "Dec 4th"). Before,
  `\d{1,2}\b` failed before "st", and "Tuesday, December 1st" was only right
  because the parser fell back to "Tuesday".

**Tests (`test/select_call.test.js`):** a parallel-call test using the real message
text (Tue shown first, Wed takes over after Tue's game ends) and an ordinal-date test.
`npm test`: 33 JS + 9 Python tests pass.

## 2. Panel and poller broken by the repo rename — committed `dc1c6cf` (+ local fixes)

**Symptom:** The genmon widget showed
`/home/dcar/projects/bball-chat/bin/bball-genmon: No such file or directory`.

**Stale old-path references found:**
| Where | Fix |
|---|---|
| xfconf `/plugins/plugin-19/command` | set to `/home/dcar/projects/ball-chat/bin/bball-genmon` |
| `~/.config/systemd/user/bball-poller.{service,timer}` symlinks | relinked with `systemctl --user link`, timer re-enabled |
| `~/.local/bin/bball` symlink | repointed to `ball-chat/bin/bball` |
| `systemd/bball-poller.service` `ExecStart` / `WorkingDirectory` | updated in repo |
| `README.md`, `ARCHITECTURE.md` genmon setup paths | updated in repo |

Cache and config paths (`~/.cache/bball-chat`, `~/.config/bball-chat`) keep their names.

**Gotchas hit along the way:**
- `systemctl --user reenable` on a *linked* unit deletes the link in
  `~/.config/systemd/user`, so it ended with "Unit does not exist". Fix: `systemctl --user link …`, then `enable`.
- `xfce4-panel -r` run from the agent's shell killed the panel and it didn't come back.
  It was restarted with `setsid -f xfce4-panel` (with `DISPLAY` and the session D-Bus address set).
- When the old panel shut down, it saved its in-memory config and **overwrote** the
  xfconf change with the old path. Genmon also reads its command only when it starts.
- **Workaround:** a symlink `/home/dcar/projects/bball-chat` → `ball-chat` (outside
  the repo) made the running widget work right away. The panel now shows a cyan **8**.

## Follow-up

To drop the compatibility symlink: right-click the widget → Properties, set the
command to `/home/dcar/projects/ball-chat/bin/bball-genmon`, then
`rm /home/dcar/projects/bball-chat`.

**Lesson:** don't restart the XFCE panel from an agent shell. Change genmon settings
through its Properties dialog (or before a clean logout), because the running panel
overwrites xfconf when it exits.
