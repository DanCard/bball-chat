import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatGenmonXml, formatModeNotification } from '../lib/format.js';

const FUTURE_EXPIRY = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
const PAST_EXPIRY = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();

function makeStatus({ mtvActive = true, moffettActive = true, mtvError = null, moffettError = null, authError = false } = {}) {
  return {
    updated_at: new Date().toISOString(),
    last_attempt_at: new Date().toISOString(),
    spaces: {
      mtv: {
        name: 'Lunch bball MTV',
        error: mtvError,
        auth_error: authError,
        active_call: {
          text: 'Game call today 12pm @Garfield',
          sender: 'wesley c',
          basketball_count: 10,
          plus_count: 1,
          question_count: 2,
          is_today: true,
          expires_at: mtvActive ? FUTURE_EXPIRY : PAST_EXPIRY,
          attendees: ['Alice', 'Bob'],
          maybes: ['Charlie']
        }
      },
      moffett: {
        name: 'Moffett Place Basketball',
        error: moffettError,
        auth_error: authError,
        active_call: {
          text: 'Call for basketball 5pm @MPD237',
          sender: 'Greg Ganger',
          basketball_count: 6,
          plus_count: 0,
          question_count: 1,
          is_today: true,
          expires_at: moffettActive ? FUTURE_EXPIRY : PAST_EXPIRY,
          attendees: ['Dana', 'Evan'],
          maybes: []
        }
      }
    }
  };
}

describe('formatGenmonXml mode-scoped tooltips', () => {
  it('in mtv mode shows only MTV details and never mentions Moffett', () => {
    const status = makeStatus({ mtvActive: true, moffettActive: true, moffettError: 'fetch failed (EAI_AGAIN)' });
    const xml = formatGenmonXml(status, { mode: 'mtv', orientation: 'rotated' });

    assert.match(xml, /=== Pickup Basketball — MTV Only ===/);
    assert.match(xml, /Lunch bball MTV \[TODAY\]/);
    assert.match(xml, /Game call today 12pm @Garfield/);
    assert.match(xml, /RSVP: 10 🏀 \(\+1\) \(2 ❓\)/);
    assert.match(xml, /\[Click to switch to All Sites\]/);

    assert.doesNotMatch(xml, /Moffett/i);
    assert.doesNotMatch(xml, /MPD237/);
    assert.doesNotMatch(xml, /Greg Ganger/);
    assert.doesNotMatch(xml, /Offline \/ poll failed/);
  });

  it('in mtv mode when idle still omits Moffett completely', () => {
    const status = makeStatus({ mtvActive: false, moffettActive: false });
    const xml = formatGenmonXml(status, { mode: 'mtv', orientation: 'rotated' });

    assert.match(xml, /=== Pickup Basketball — MTV Only ===/);
    assert.match(xml, /• Lunch bball MTV: No active game call found/);
    assert.match(xml, /\[Click to switch to All Sites\]/);
    assert.doesNotMatch(xml, /Moffett/i);
  });

  it('in moffett mode shows only Moffett details and omits MTV game status and MTV-only errors', () => {
    const status = makeStatus({ mtvActive: true, moffettActive: true, mtvError: 'fetch failed (EAI_AGAIN)' });
    const xml = formatGenmonXml(status, { mode: 'moffett', orientation: 'rotated' });

    assert.match(xml, /=== Pickup Basketball — Moffett Place Only ===/);
    assert.match(xml, /Moffett Place Basketball \[TODAY\]/);
    assert.match(xml, /Call for basketball 5pm @MPD237/);
    assert.match(xml, /RSVP: 6 🏀 \(1 ❓\)/);
    assert.match(xml, /\[Click to switch to MTV Only\]/);

    assert.doesNotMatch(xml, /Lunch bball MTV/);
    assert.doesNotMatch(xml, /Garfield/);
    assert.doesNotMatch(xml, /wesley c/);
    assert.doesNotMatch(xml, /Offline \/ poll failed/);
  });

  it('in all mode shows both MTV and Moffett details and names next mode', () => {
    const status = makeStatus({ mtvActive: true, moffettActive: true });
    const xml = formatGenmonXml(status, { mode: 'all', orientation: 'rotated' });

    assert.match(xml, /=== Pickup Basketball — All Sites \(MTV top, Moffett bottom\) ===/);
    assert.match(xml, /Lunch bball MTV \[TODAY\]/);
    assert.match(xml, /Moffett Place Basketball \[TODAY\]/);
    assert.match(xml, /\[Click to switch to Moffett Place Only\]/);
  });
});

describe('formatModeNotification', () => {
  it('describes MTV only without mentioning Moffett', () => {
    const active = formatModeNotification('mtv', makeStatus({ mtvActive: true, moffettActive: true }));
    assert.equal(active.title, 'Pickup Basketball — MTV Only');
    assert.match(active.body, /Lunch bball MTV \[TODAY\]: 10 🏀/);
    assert.match(active.body, /Garfield/);
    assert.match(active.body, /Showing MTV only\. Click again for All Sites\./);
    assert.doesNotMatch(active.body, /Moffett/i);

    const idle = formatModeNotification('mtv', makeStatus({ mtvActive: false, moffettActive: true }));
    assert.match(idle.body, /Lunch bball MTV: No active game call/);
    assert.doesNotMatch(idle.body, /Moffett/i);
  });

  it('describes Moffett Place only without MTV game details', () => {
    const active = formatModeNotification('moffett', makeStatus({ mtvActive: true, moffettActive: true }));
    assert.equal(active.title, 'Pickup Basketball — Moffett Place Only');
    assert.match(active.body, /Moffett Place \[TODAY\]: 6 🏀/);
    assert.match(active.body, /MPD237/);
    assert.match(active.body, /Showing Moffett Place only\. Click again for MTV Only\./);
    assert.doesNotMatch(active.body, /Garfield/);
    assert.doesNotMatch(active.body, /Lunch bball MTV/);
  });

  it('describes both sites in all mode', () => {
    const active = formatModeNotification('all', makeStatus({ mtvActive: true, moffettActive: false }));
    assert.equal(active.title, 'Pickup Basketball — All Sites');
    assert.match(active.body, /MTV \[TODAY\]: 10 🏀/);
    assert.match(active.body, /Moffett Place: No active game call/);
    assert.match(active.body, /Showing both sites \(MTV top, Moffett bottom\)\. Click again for Moffett Place Only\./);
  });

  it('includes login warning when auth_error is present', () => {
    const res = formatModeNotification('mtv', makeStatus({ authError: true }));
    assert.match(res.body, /Google login error/);
  });
});
