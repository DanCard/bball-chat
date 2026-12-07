import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runPoll } from '../lib/poller.js';
import { createLogger, formatErrorDetails } from '../lib/logger.js';
import { isAuthError } from '../lib/auth.js';
import { formatGenmonXml } from '../lib/format.js';

const TEST_CONFIG = {
  mode: 'all',
  layout: 'stacked',
  orientation: 'rotated',
  spaces: [
    { key: 'mtv', id: 'spaces/MTV', name: 'Lunch bball MTV', short_name: 'MTV', url: 'https://chat.google.com/room/MTV' },
    { key: 'moffett', id: 'spaces/MP', name: 'Moffett Place Basketball', short_name: 'MP', url: 'https://chat.google.com/room/MP' }
  ]
};

const PREV_STATUS = {
  updated_at: '2026-12-07T19:05:33.000Z',
  last_attempt_at: '2026-12-07T19:05:33.000Z',
  spaces: {
    mtv: {
      id: 'spaces/MTV',
      name: 'Lunch bball MTV',
      short_name: 'MTV',
      url: 'https://chat.google.com/room/MTV',
      last_success_at: '2026-12-07T19:05:33.000Z',
      stale: false,
      active_call: {
        message_id: 'spaces/MTV/messages/1',
        text: 'Game call for Tue, Dec 8, 1145a-115p',
        sender: 'wesley c',
        basketball_count: 11,
        ball_count: 11,
        plus_count: 0,
        question_count: 0,
        is_today: false,
        expires_at: '2099-12-08T23:15:00.000Z',
        attendees: ['wesley c'],
        maybes: []
      }
    },
    moffett: {
      id: 'spaces/MP',
      name: 'Moffett Place Basketball',
      short_name: 'MP',
      url: 'https://chat.google.com/room/MP',
      last_success_at: '2026-12-07T19:05:33.000Z',
      stale: false,
      active_call: {
        message_id: 'spaces/MP/messages/2',
        text: 'Call for basketball Monday Dec 7 at 5PM',
        sender: 'Greg Ganger',
        basketball_count: 4,
        ball_count: 4,
        plus_count: 0,
        question_count: 1,
        is_today: true,
        expires_at: '2099-12-08T04:00:00.000Z',
        attendees: ['Greg Ganger'],
        maybes: ['Jason Tang']
      }
    }
  }
};

function makeNetworkError(code = 'EAI_AGAIN') {
  const err = new TypeError('fetch failed');
  err.cause = Object.assign(new Error(`getaddrinfo ${code} chat.googleapis.com`), {
    code,
    syscall: 'getaddrinfo',
    hostname: 'chat.googleapis.com'
  });
  return err;
}

function makeMemoryLogger() {
  const entries = [];
  return {
    entries,
    info: (m) => entries.push({ level: 'INFO', msg: m }),
    warn: (m) => entries.push({ level: 'WARN', msg: m }),
    error: (m) => entries.push({ level: 'ERROR', msg: m })
  };
}

describe('Poller cache preservation and retry after resume', () => {
  it('preserves cached active_call and updated_at when offline after sleep/resume', async () => {
    let saved = null;
    let rendered = 0;
    const sleeps = [];
    const logger = makeMemoryLogger();

    // 21 minutes later (simulates resume from sleep)
    const now = new Date('2026-12-07T19:27:01.000Z');

    const result = await runPoll({
      config: TEST_CONFIG,
      previousStatus: PREV_STATUS,
      fetchSpaceCall: async () => { throw makeNetworkError('EAI_AGAIN'); },
      checkAuthError: isAuthError,
      saveStatusFn: (s) => { saved = s; },
      renderFn: () => { rendered++; },
      logger,
      retryDelaysMs: [3000, 6000],
      sleepFn: async (ms) => { sleeps.push(ms); },
      nowFn: () => now
    });

    assert.equal(result.outcome, 'cached_fallback');
    assert.equal(result.okCount, 0);
    assert.equal(result.preservedCount, 2);
    assert.deepEqual(sleeps, [3000, 6000]);
    assert.equal(rendered, 1);

    // Cached calls and original updated_at MUST survive intact
    assert.equal(saved.updated_at, PREV_STATUS.updated_at);
    assert.equal(saved.last_attempt_at, now.toISOString());
    assert.equal(saved.spaces.mtv.active_call.basketball_count, 11);
    assert.equal(saved.spaces.moffett.active_call.basketball_count, 4);
    assert.equal(saved.spaces.mtv.stale, true);
    assert.equal(saved.spaces.mtv.auth_error, false);
    assert.equal(saved.spaces.mtv.error_code, 'EAI_AGAIN');
    assert.match(saved.spaces.mtv.error, /EAI_AGAIN/);

    // Logs must capture sleep/resume gap, error cause, and cache preservation
    const allLogs = logger.entries.map(e => `${e.level}: ${e.msg}`).join('\n');
    assert.match(allLogs, /possible sleep\/resume/);
    assert.match(allLogs, /EAI_AGAIN/);
    assert.match(allLogs, /preserving cached active_call/);
    assert.match(allLogs, /outcome=cached_fallback/);
  });

  it('recovers automatically on retry when network comes back after resume', async () => {
    let saved = null;
    const callsBySpace = { 'spaces/MTV': 0, 'spaces/MP': 0 };
    const sleeps = [];
    const logger = makeMemoryLogger();
    const now = new Date('2026-12-07T19:27:06.000Z');

    const result = await runPoll({
      config: TEST_CONFIG,
      previousStatus: PREV_STATUS,
      fetchSpaceCall: async (spaceId) => {
        callsBySpace[spaceId]++;
        // Attempt 1 fails (network still waking), attempt 2 succeeds
        if (callsBySpace[spaceId] === 1) {
          throw makeNetworkError('ENETUNREACH');
        }
        return {
          ...PREV_STATUS.spaces[spaceId === 'spaces/MTV' ? 'mtv' : 'moffett'].active_call,
          basketball_count: spaceId === 'spaces/MTV' ? 12 : 5
        };
      },
      checkAuthError: isAuthError,
      saveStatusFn: (s) => { saved = s; },
      renderFn: () => {},
      logger,
      retryDelaysMs: [3000, 6000, 12000],
      sleepFn: async (ms) => { sleeps.push(ms); },
      nowFn: () => now
    });

    assert.equal(result.outcome, 'ok');
    assert.equal(result.okCount, 2);
    assert.deepEqual(sleeps, [3000]);
    assert.equal(saved.updated_at, now.toISOString());
    assert.equal(saved.spaces.mtv.active_call.basketball_count, 12);
    assert.equal(saved.spaces.moffett.active_call.basketball_count, 5);
    assert.equal(saved.spaces.mtv.stale, false);
    assert.equal(saved.spaces.mtv.error, undefined);
  });

  it('only retries spaces that failed and preserves cache on partial outage', async () => {
    let saved = null;
    const callsBySpace = { 'spaces/MTV': 0, 'spaces/MP': 0 };

    const result = await runPoll({
      config: TEST_CONFIG,
      previousStatus: PREV_STATUS,
      fetchSpaceCall: async (spaceId) => {
        callsBySpace[spaceId]++;
        if (spaceId === 'spaces/MTV') {
          return { ...PREV_STATUS.spaces.mtv.active_call, basketball_count: 13 };
        }
        throw makeNetworkError('ETIMEDOUT');
      },
      checkAuthError: isAuthError,
      saveStatusFn: (s) => { saved = s; },
      retryDelaysMs: [100, 200],
      sleepFn: async () => {}
    });

    assert.equal(callsBySpace['spaces/MTV'], 1, 'already-succeeded space must not be re-fetched');
    assert.equal(callsBySpace['spaces/MP'], 3, 'failing space retried all attempts');
    assert.equal(result.outcome, 'partial_cached');
    assert.equal(saved.spaces.mtv.active_call.basketball_count, 13);
    assert.equal(saved.spaces.mtv.stale, false);
    assert.equal(saved.spaces.moffett.active_call.basketball_count, 4);
    assert.equal(saved.spaces.moffett.stale, true);
  });

  it('does not retry auth errors and flags auth_error immediately', async () => {
    let saved = null;
    let attempts = 0;
    const sleeps = [];

    const result = await runPoll({
      config: TEST_CONFIG,
      previousStatus: PREV_STATUS,
      fetchSpaceCall: async () => {
        attempts++;
        throw new Error('Failed to fetch messages for spaces/MTV (401): UNAUTHENTICATED');
      },
      checkAuthError: isAuthError,
      saveStatusFn: (s) => { saved = s; },
      retryDelaysMs: [3000, 6000],
      sleepFn: async (ms) => { sleeps.push(ms); }
    });

    assert.equal(attempts, 2); // 1 attempt per space, zero retries
    assert.deepEqual(sleeps, []);
    assert.equal(result.outcome, 'auth_error');
    assert.equal(saved.spaces.mtv.auth_error, true);
    assert.equal(saved.spaces.mtv.active_call.basketball_count, 11);
  });
});

describe('formatErrorDetails & logger', () => {
  it('captures nested fetch cause code and hostname', () => {
    const details = formatErrorDetails(makeNetworkError('EAI_AGAIN'));
    assert.equal(details.code, 'EAI_AGAIN');
    assert.match(details.cause, /EAI_AGAIN/);
    assert.match(details.cause, /chat\.googleapis\.com/);
    assert.equal(details.summary, 'fetch failed (EAI_AGAIN)');
  });

  it('writes log lines and rotates when exceeding maxBytes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bball-log-test-'));
    const logFile = path.join(tmpDir, 'bball.log');
    try {
      const logger = createLogger('test', { logFile, echo: false, maxBytes: 120 });
      logger.info('first line with enough content to exceed limit '.repeat(2));
      logger.warn('second line triggers rotation');

      assert.equal(fs.existsSync(`${logFile}.1`), true);
      assert.equal(fs.existsSync(logFile), true);
      assert.match(fs.readFileSync(logFile, 'utf8'), /second line triggers rotation/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('formatGenmonXml with cached offline fallback and click path', () => {
  it('keeps cached RSVP counts, shows offline warning, and uses valid bin/bball path', () => {
    const cachedStatus = {
      updated_at: '2026-12-07T19:05:33.000Z',
      last_attempt_at: '2026-12-07T19:27:01.000Z',
      spaces: {
        mtv: { ...PREV_STATUS.spaces.mtv, stale: true, error: 'fetch failed (EAI_AGAIN)', auth_error: false },
        moffett: { ...PREV_STATUS.spaces.moffett, stale: true, error: 'fetch failed (EAI_AGAIN)', auth_error: false }
      }
    };

    const xml = formatGenmonXml(cachedStatus, TEST_CONFIG);
    assert.match(xml, /11/);
    assert.match(xml, /4/);
    assert.match(xml, /Offline \/ poll failed \(showing cached data\): fetch failed \(EAI_AGAIN\)/);
    assert.match(xml, /Last attempt:/);
    // Click path must point to existing ball-chat/bin/bball, not nonexistent bball-chat/bin/bball
    const clickMatch = xml.match(/<click>(.*?) toggle<\/click>/);
    assert.ok(clickMatch, 'expected <click> tag');
    assert.equal(fs.existsSync(clickMatch[1]), true, `click binary should exist: ${clickMatch[1]}`);
  });
});
