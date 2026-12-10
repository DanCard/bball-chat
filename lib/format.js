import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isGameExpired } from './game_time.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BBALL_BIN = path.resolve(__dirname, '..', 'bin', 'bball');
const WIDGET_IMAGE = path.join(os.homedir(), '.cache', 'bball-chat', 'widget.png');
const WIDGET_MTV = path.join(os.homedir(), '.cache', 'bball-chat', 'widget_mtv.png');
const WIDGET_MOFFETT = path.join(os.homedir(), '.cache', 'bball-chat', 'widget_moffett.png');

/**
 * Escapes characters for Pango / XML.
 */
function escapeXml(unsafe) {
  if (!unsafe) return '';
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Wraps tooltip text with Pango markup font size if provided.
 */
function formatTooltip(text, fontSize) {
  const escaped = escapeXml(text);
  if (!fontSize) return escaped;
  return `<span font='${fontSize}'>${escaped}</span>`;
}

/**
 * Formats status data into XFCE Genmon XML output.
 * @param {object} statusData Cached status data.
 * @param {object} config Configuration object.
 * @param {string} [targetSite] Optional target site: 'mtv' or 'moffett'.
 */
export function formatGenmonXml(statusData, config, targetSite) {
  const tooltipFontSize = config.tooltip_font_size || 18;

  if (!statusData || !statusData.spaces) {
    return [
      "<txt><span font='Sans Bold 10' foreground='#888888'>🏀 --</span></txt>",
      `<tool>${formatTooltip("bball-chat: No cached status yet. Polling Google Chat...", tooltipFontSize)}</tool>`,
      `<click>${BBALL_BIN} poll</click>`
    ].join('\n');
  }

  const now = new Date();
  const mtvSpace = statusData.spaces.mtv || {};
  const moffettSpace = statusData.spaces.moffett || {};

  const rawMtvCall = mtvSpace.active_call;
  const rawMoffettCall = moffettSpace.active_call;

  const mtvCall = (rawMtvCall && !isGameExpired(rawMtvCall, now)) ? rawMtvCall : null;
  const moffettCall = (rawMoffettCall && !isGameExpired(rawMoffettCall, now)) ? rawMoffettCall : null;

  const authWarning = Object.values(statusData.spaces).some(s => s && s.auth_error)
    ? '⚠ GOOGLE LOGIN ERROR: counts are not updating.\nUse the google-workspace MCP in Claude Code to log in again, then run `bball poll`.\n'
    : '';

  const formatOfflineWarning = (spacesList) => {
    const failed = spacesList.filter(s => s && s.error && !s.auth_error);
    if (failed.length === 0) return '';
    const uniqueErrors = [...new Set(failed.map(s => s.error))];
    return `⚠ Offline / poll failed (showing cached data): ${uniqueErrors.join('; ')}\n`;
  };
  const allOfflineWarning = authWarning ? '' : formatOfflineWarning(Object.values(statusData.spaces));
  const mtvOfflineWarning = authWarning ? '' : formatOfflineWarning([mtvSpace]);
  const moffettOfflineWarning = authWarning ? '' : formatOfflineWarning([moffettSpace]);

  const mtvCount = mtvCall ? mtvCall.basketball_count : '-';
  const moffettCount = moffettCall ? moffettCall.basketball_count : '-';

  const fontSize = config.font_size || 20;
  const showEmoji = Boolean(config.show_emoji);
  const emojiPrefix = showEmoji ? '🏀 ' : '';
  const emojiLine = showEmoji ? '🏀\n' : '';
  const updatedAt = statusData.updated_at ? new Date(statusData.updated_at) : null;
  const lastAttemptAt = statusData.last_attempt_at ? new Date(statusData.last_attempt_at) : null;
  const isStale = updatedAt && (Date.now() - updatedAt.getTime() > 1000 * 60 * 30);
  const color = isStale ? '#888888' : '#FFA500';

  const orientation = config.orientation || 'upright';

  // If a specific target site is requested (Scenario A: two separate genmon items)
  if (targetSite === 'mtv') {
    const plusNote = mtvCall && mtvCall.plus_count > 0 ? ` (+${mtvCall.plus_count})` : '';
    const qCount = mtvCall && mtvCall.question_count > 0 ? ` (${mtvCall.question_count} ❓)` : '';
    const todayMarker = mtvCall && mtvCall.is_today ? ' [TODAY]' : '';
    const attList = mtvCall && mtvCall.attendees && mtvCall.attendees.length > 0 ? `Attendees: ${mtvCall.attendees.join(', ')}` : '';
    const maybeList = mtvCall && mtvCall.maybes && mtvCall.maybes.length > 0 ? `Maybes: ${mtvCall.maybes.join(', ')}` : '';
    const toolLines = [
      authWarning,
      mtvOfflineWarning,
      `=== Lunch bball MTV${todayMarker} ===`,
      mtvCall ? `Call: ${mtvCall.text}` : 'No active game call',
      mtvCall ? `RSVP: ${mtvCount} 🏀${plusNote}${qCount}` : '',
      attList,
      maybeList,
      mtvCall ? `Organizer: ${mtvCall.sender}` : '',
      mtvSpace.url ? `\n[Click to open Lunch bball MTV in Google Chat]` : ''
    ].filter(Boolean).join('\n');

    const clickCmd = mtvSpace.url ? `xdg-open ${mtvSpace.url}` : `${BBALL_BIN} poll`;
    if (orientation === 'upright' && fs.existsSync(WIDGET_MTV)) {
      return [
        `<img>${WIDGET_MTV}</img>`,
        `<tool>${formatTooltip(toolLines, tooltipFontSize)}</tool>`
      ].join('\n');
    }
    return [
      `<txt><span font='Sans Bold ${fontSize}' foreground='#00D2FF'>${emojiPrefix}${mtvCount}</span></txt>`,
      `<tool>${formatTooltip(toolLines, tooltipFontSize)}</tool>`,
      `<click>${clickCmd}</click>`
    ].join('\n');
  }

  if (targetSite === 'moffett' || targetSite === 'mp') {
    const plusNote = moffettCall && moffettCall.plus_count > 0 ? ` (+${moffettCall.plus_count})` : '';
    const qCount = moffettCall && moffettCall.question_count > 0 ? ` (${moffettCall.question_count} ❓)` : '';
    const todayMarker = moffettCall && moffettCall.is_today ? ' [TODAY]' : '';
    const attList = moffettCall && moffettCall.attendees && moffettCall.attendees.length > 0 ? `Attendees: ${moffettCall.attendees.join(', ')}` : '';
    const maybeList = moffettCall && moffettCall.maybes && moffettCall.maybes.length > 0 ? `Maybes: ${moffettCall.maybes.join(', ')}` : '';
    const toolLines = [
      authWarning,
      moffettOfflineWarning,
      `=== Moffett Place Basketball${todayMarker} ===`,
      moffettCall ? `Call: ${moffettCall.text}` : 'No active game call',
      moffettCall ? `RSVP: ${moffettCount} 🏀${plusNote}${qCount}` : '',
      attList,
      maybeList,
      moffettCall ? `Organizer: ${moffettCall.sender}` : '',
      moffettSpace.url ? `\n[Click to open Moffett Place in Google Chat]` : ''
    ].filter(Boolean).join('\n');

    const clickCmd = moffettSpace.url ? `xdg-open ${moffettSpace.url}` : `${BBALL_BIN} poll`;
    if (orientation === 'upright' && fs.existsSync(WIDGET_MOFFETT)) {
      return [
        `<img>${WIDGET_MOFFETT}</img>`,
        `<tool>${formatTooltip(toolLines, tooltipFontSize)}</tool>`
      ].join('\n');
    }
    return [
      `<txt><span font='Sans Bold ${fontSize}' foreground='${color}'>${emojiPrefix}${moffettCount}</span></txt>`,
      `<tool>${formatTooltip(toolLines, tooltipFontSize)}</tool>`,
      `<click>${clickCmd}</click>`
    ].join('\n');
  }

  const rawMode = (config.mode || 'all').toLowerCase();
  const mode = (rawMode === 'mtv' || rawMode === 'moffett') ? rawMode : 'all';
  const layout = config.layout || 'stacked';
  const sep = config.separator === 'slash' ? '/' : ' ';
  let displayText = '';
  let activeModeLabel = '';
  let nextModeLabel = '';

  if (layout === 'stacked') {
    switch (mode) {
      case 'mtv':
        displayText = `${emojiLine}${mtvCount}`;
        activeModeLabel = 'MTV Only';
        nextModeLabel = 'All Sites';
        break;

      case 'moffett':
        displayText = `${emojiLine}${moffettCount}`;
        activeModeLabel = 'Moffett Place Only';
        nextModeLabel = 'MTV Only';
        break;

      case 'all':
      default:
        // MTV first, Moffett second
        displayText = `${emojiLine}${mtvCount}\n${moffettCount}`;
        activeModeLabel = 'All Sites (MTV top, Moffett bottom)';
        nextModeLabel = 'Moffett Place Only';
        break;
    }
  } else {
    // Rotated (single line sideways)
    switch (mode) {
      case 'mtv':
        displayText = config.show_site_prefix ? `${emojiPrefix}MTV: ${mtvCount}` : `${emojiPrefix}${mtvCount}`;
        activeModeLabel = 'MTV Only';
        nextModeLabel = 'All Sites';
        break;

      case 'moffett':
        displayText = config.show_site_prefix ? `${emojiPrefix}MP: ${moffettCount}` : `${emojiPrefix}${moffettCount}`;
        activeModeLabel = 'Moffett Place Only';
        nextModeLabel = 'MTV Only';
        break;

      case 'all':
      default:
        // First number MTV, second number Moffett
        displayText = `${emojiPrefix}${mtvCount}${sep}${moffettCount}`;
        activeModeLabel = 'All Sites (MTV top, Moffett bottom)';
        nextModeLabel = 'Moffett Place Only';
        break;
    }
  }

  const modeOfflineWarning = mode === 'mtv'
    ? mtvOfflineWarning
    : mode === 'moffett'
      ? moffettOfflineWarning
      : allOfflineWarning;

  const pushSiteDetails = (lines, activeTitle, idleTitle, call) => {
    if (call) {
      const todayMarker = call.is_today ? ' [TODAY]' : '';
      const plusNote = call.plus_count > 0 ? ` (+${call.plus_count})` : '';
      const qCount = call.question_count > 0 ? ` (${call.question_count} ❓)` : '';
      lines.push(`\n• ${activeTitle}${todayMarker}:`);
      lines.push(`  Call: ${call.text}`);
      lines.push(`  RSVP: ${call.basketball_count} 🏀${plusNote}${qCount}`);
      if (call.attendees && call.attendees.length > 0) {
        lines.push(`  Attendees: ${call.attendees.join(', ')}`);
      }
      if (call.maybes && call.maybes.length > 0) {
        lines.push(`  Maybes: ${call.maybes.join(', ')}`);
      }
      lines.push(`  Organizer: ${call.sender}`);
    } else {
      lines.push(`\n• ${idleTitle}: No active game call found`);
    }
  };

  // Build multi-line tooltip scoped to the active display mode
  const toolLines = [];
  if (authWarning) toolLines.push(authWarning);
  if (modeOfflineWarning) toolLines.push(modeOfflineWarning);
  toolLines.push(`=== Pickup Basketball — ${activeModeLabel} ===`);

  if (mode === 'all' || mode === 'mtv') {
    pushSiteDetails(toolLines, 'Lunch bball MTV', 'Lunch bball MTV', mtvCall);
  }
  if (mode === 'all' || mode === 'moffett') {
    pushSiteDetails(toolLines, 'Moffett Place Basketball', 'Moffett Place', moffettCall);
  }

  if (updatedAt) {
    toolLines.push(`\nLast updated: ${updatedAt.toLocaleTimeString()}`);
  } else {
    toolLines.push('\nLast updated: Never');
  }
  if (modeOfflineWarning && lastAttemptAt && (!updatedAt || lastAttemptAt.getTime() !== updatedAt.getTime())) {
    toolLines.push(`Last attempt: ${lastAttemptAt.toLocaleTimeString()} (failed)`);
  }
  toolLines.push(`\n[Click to switch to ${nextModeLabel}]`);

  const escapedText = escapeXml(displayText);
  const escapedTool = formatTooltip(toolLines.join('\n'), tooltipFontSize);

  if (orientation === 'upright' && fs.existsSync(WIDGET_IMAGE)) {
    return [
      `<img>${WIDGET_IMAGE}</img>`,
      `<tool>${escapedTool}</tool>`,
      `<click>${BBALL_BIN} toggle</click>`
    ].join('\n');
  }

  return [
    `<txt><span font='Sans Bold ${fontSize}' foreground='${color}'>${escapedText}</span></txt>`,
    `<tool>${escapedTool}</tool>`,
    `<click>${BBALL_BIN} toggle</click>`
  ].join('\n');
}

function truncateText(text, maxLen = 100) {
  if (!text) return '';
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function formatCallSummary(siteLabel, call) {
  if (!call) return `${siteLabel}: No active game call`;
  const plusNote = call.plus_count > 0 ? ` (+${call.plus_count})` : '';
  const qNote = call.question_count > 0 ? ` (${call.question_count} ❓)` : '';
  const todayMarker = call.is_today ? ' [TODAY]' : '';
  const snippet = call.text ? ` — ${truncateText(call.text, 90)}` : '';
  return `${siteLabel}${todayMarker}: ${call.basketball_count} 🏀${plusNote}${qNote}${snippet}`;
}

/**
 * Formats a concise, mode-scoped desktop notification for mode switches.
 * @param {string} mode Active mode ('all', 'moffett', or 'mtv').
 * @param {object|null} statusData Cached status data.
 * @param {Date} [now] Reference timestamp for game expiry checks.
 * @returns {{ title: string, body: string }}
 */
export function formatModeNotification(mode, statusData, now = new Date()) {
  const normalized = (mode === 'mtv' || mode === 'moffett') ? mode : 'all';
  const spaces = statusData?.spaces || {};
  const rawMtv = spaces.mtv?.active_call;
  const rawMoffett = spaces.moffett?.active_call;
  const mtvCall = (rawMtv && !isGameExpired(rawMtv, now)) ? rawMtv : null;
  const moffettCall = (rawMoffett && !isGameExpired(rawMoffett, now)) ? rawMoffett : null;

  const hasAuthError = Object.values(spaces).some(s => s && s.auth_error);
  const lines = [];
  if (hasAuthError) {
    lines.push('⚠ Google login error — counts are not updating.');
  }

  if (normalized === 'mtv') {
    lines.push(formatCallSummary('Lunch bball MTV', mtvCall));
    lines.push('Showing MTV only. Click again for All Sites.');
    return {
      title: 'Pickup Basketball — MTV Only',
      body: lines.join('\n')
    };
  }

  if (normalized === 'moffett') {
    lines.push(formatCallSummary('Moffett Place', moffettCall));
    lines.push('Showing Moffett Place only. Click again for MTV Only.');
    return {
      title: 'Pickup Basketball — Moffett Place Only',
      body: lines.join('\n')
    };
  }

  lines.push(formatCallSummary('MTV', mtvCall));
  lines.push(formatCallSummary('Moffett Place', moffettCall));
  lines.push('Showing both sites (MTV top, Moffett bottom). Click again for Moffett Place Only.');
  return {
    title: 'Pickup Basketball — All Sites',
    body: lines.join('\n')
  };
}
