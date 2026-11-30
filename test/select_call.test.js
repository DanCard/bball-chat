import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { selectGameCall, isTrackedGameCall } from '../lib/chat.js';
import { getGameEndDate } from '../lib/game_time.js';

function cand(text, create_time, now) {
  return { text, msg: { createTime: create_time }, gameEnd: getGameEndDate({ text, create_time }, now) };
}

describe('selectGameCall', () => {
  // Newest first, as returned by the Chat API
  const tomorrowText = 'GAME CALL Tomorrow Thursday at Garfield at noon';
  const todayText = 'Game call for Wed, Nov 4, 1145a-115p @GARfield';
  const build = (now) => [
    cand(tomorrowText, '2026-11-04T18:20:32Z', now),
    cand(todayText, '2026-11-02T22:01:34Z', now)
  ];

  it("follows today's game before it ends, even if tomorrow's call is newer", () => {
    const now = new Date(2026, 10, 4, 10, 37);
    assert.equal(selectGameCall(build(now), now).text, todayText);
  });

  it("advances to tomorrow's call once today's game has ended", () => {
    const now = new Date(2026, 10, 4, 13, 30);
    assert.equal(selectGameCall(build(now), now).text, tomorrowText);
  });

  it('resolves "tomorrow" relative to the post date, not the current date', () => {
    const now = new Date(2026, 10, 5, 9, 0); // Thursday morning
    const c = selectGameCall(build(now), now);
    assert.equal(c.text, tomorrowText);
    assert.equal(c.gameEnd.getDate(), 5);
  });

  it('falls back to the most recent call when all games are over', () => {
    const now = new Date(2026, 10, 6, 9, 0);
    assert.equal(selectGameCall(build(now), now).text, tomorrowText);
  });

  it('shows the earlier of two parallel calls, even when the later one mentions "tmrw"', () => {
    // Mon Nov 30: Tue's call was posted first, then a parallel call for Wed
    const tueText = 'Game call for Tues, Dec 1, 1145a-115p @GARfield';
    const wedText = "As mentioned, I can't make tmrw/Tue, so issuing a parallel game call for Wed, Dec 2, 1145a-115p @GARfield";
    const now = new Date(2026, 10, 30, 13, 0);
    const cands = [
      cand(wedText, '2026-11-30T20:49:02Z', now),
      cand(tueText, '2026-11-30T18:00:00Z', now)
    ];
    assert.equal(cands[0].gameEnd.getDate(), 2);
    assert.equal(selectGameCall(cands, now).text, tueText);
    // Once Tuesday's game ends, Wednesday's call takes over
    const later = new Date(2026, 11, 1, 14, 0);
    assert.equal(selectGameCall(cands, later).text, wedText);
  });

  it('parses ordinal month dates like "December 4th"', () => {
    const end = getGameEndDate({ text: 'Game call for Fri, December 4th, 1145a-115p', create_time: '2026-11-30T18:00:00Z' });
    assert.equal(end.getMonth(), 11);
    assert.equal(end.getDate(), 4);
  });

  it('returns null with no candidates', () => {
    assert.equal(selectGameCall([]), null);
  });
});

describe('isTrackedGameCall', () => {
  it('ignores messages with zero RSVPs, even if they look like a game call', () => {
    assert.equal(isTrackedGameCall('Game call for Fri, Nov 6 1130a-130p @PSB', 0), false);
  });
  it('tracks a game call with RSVPs', () => {
    assert.equal(isTrackedGameCall('Game call for Fri, Nov 6 1130a-130p @PSB', 8), true);
  });
  it('ignores a request for someone else to do the call, even with reactions', () => {
    assert.equal(isTrackedGameCall("heads up i'm in SLC next week so someone else do the game call", 2), false);
  });
  it('ignores cancelled calls, even with reactions', () => {
    assert.equal(isTrackedGameCall('[Cancelled] Game call for Tues, Nov 3, 1145a-115p @GARfield', 5), false);
  });
});
