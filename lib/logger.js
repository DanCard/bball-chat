import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const DEFAULT_LOG_FILE = path.join(os.homedir(), '.cache', 'bball-chat', 'bball.log');
const MAX_LOG_BYTES = 512 * 1024; // 512 KB before rotating to bball.log.1

/**
 * Formats a Date as a local ISO-8601 timestamp with timezone offset,
 * e.g. 2026-12-07T11:27:01.234-08:00, for easy correlation with journalctl.
 */
export function formatLocalTimestamp(date = new Date()) {
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const yr = date.getFullYear();
  const mo = pad(date.getMonth() + 1);
  const dy = pad(date.getDate());
  const hr = pad(date.getHours());
  const mi = pad(date.getMinutes());
  const sc = pad(date.getSeconds());
  const ms = pad(date.getMilliseconds(), 3);
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const offH = pad(Math.floor(absMin / 60));
  const offM = pad(absMin % 60);
  return `${yr}-${mo}-${dy}T${hr}:${mi}:${sc}.${ms}${sign}${offH}:${offM}`;
}

/**
 * Extracts structured diagnostic details from an Error (including Node fetch's
 * nested `err.cause` such as ENOTFOUND / EAI_AGAIN / ENETUNREACH / TimeoutError).
 */
export function formatErrorDetails(err) {
  if (!err) {
    return { message: 'Unknown error', code: null, cause: null, summary: 'Unknown error' };
  }
  const message = String(err.message || err);
  const cause = err.cause;
  const code = err.code || cause?.code || (err.name === 'TimeoutError' ? 'ETIMEDOUT' : null);

  let causeText = null;
  if (cause) {
    const parts = [];
    if (cause.code) parts.push(cause.code);
    if (cause.syscall) parts.push(`syscall=${cause.syscall}`);
    if (cause.hostname) parts.push(`host=${cause.hostname}`);
    if (cause.message && !parts.includes(cause.message)) {
      parts.push(cause.message);
    }
    causeText = parts.length > 0 ? parts.join(' ') : String(cause);
  }

  let summary = message;
  if (code && !message.includes(code)) {
    summary = `${message} (${code})`;
  } else if (causeText && !message.includes(causeText)) {
    summary = `${message} (${causeText})`;
  }

  return { message, code, cause: causeText, summary };
}

function rotateIfNeeded(logFile, maxBytes = MAX_LOG_BYTES) {
  try {
    if (!fs.existsSync(logFile)) return;
    const stat = fs.statSync(logFile);
    if (stat.size >= maxBytes) {
      const backup = `${logFile}.1`;
      fs.renameSync(logFile, backup);
    }
  } catch {
    // Best-effort rotation; never fail the app over logging.
  }
}

export function appendLogLine(line, { logFile = DEFAULT_LOG_FILE, maxBytes = MAX_LOG_BYTES } = {}) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    rotateIfNeeded(logFile, maxBytes);
    fs.appendFileSync(logFile, `${line}\n`, 'utf8');
  } catch {
    // Best-effort file write.
  }
}

/**
 * Creates a structured logger that appends to ~/.cache/bball-chat/bball.log
 * and optionally echoes to console (stdout/stderr for journald capture).
 */
export function createLogger(component, {
  logFile = DEFAULT_LOG_FILE,
  echo = true,
  maxBytes = MAX_LOG_BYTES
} = {}) {
  function write(level, message) {
    const line = `${formatLocalTimestamp()} [${level}] [${component}] ${message}`;
    if (logFile) {
      appendLogLine(line, { logFile, maxBytes });
    }
    if (echo) {
      if (level === 'ERROR') {
        console.error(line);
      } else if (level === 'WARN') {
        console.warn(line);
      } else {
        console.log(line);
      }
    }
    return line;
  }

  return {
    info: (msg) => write('INFO', msg),
    warn: (msg) => write('WARN', msg),
    error: (msg) => write('ERROR', msg)
  };
}
