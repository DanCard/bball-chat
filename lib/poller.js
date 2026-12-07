import { formatErrorDetails } from './logger.js';

export const DEFAULT_RETRY_DELAYS_MS = [3000, 6000, 12000];
// Gaps larger than 3 minutes between poll attempts (normal interval is 90s)
// almost always indicate suspend/resume or service restart.
export const SLEEP_GAP_THRESHOLD_MS = 180 * 1000;

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function summarizeCall(call) {
  if (!call) return 'none';
  const count = call.basketball_count ?? '?';
  const expires = call.expires_at ?? 'none';
  return `count=${count} expires_at=${expires}`;
}

/**
 * Polls all configured spaces, retrying transient (non-auth) failures with
 * backoff, and preserving cached `active_call` data whenever a poll fails so
 * transient network outages (e.g. immediately after resume from sleep) never
 * wipe the widget output.
 */
export async function runPoll({
  config,
  previousStatus = null,
  fetchSpaceCall,
  checkAuthError,
  saveStatusFn,
  renderFn = null,
  logger = { info: () => {}, warn: () => {}, error: () => {} },
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  sleepFn = defaultSleep,
  nowFn = () => new Date()
}) {
  const startDate = nowFn();
  const startMs = startDate.getTime();
  const spaces = config?.spaces || [];

  // Log startup context including any sleep/resume gap from previous attempt
  const prevAttemptIso = previousStatus?.last_attempt_at || previousStatus?.updated_at || null;
  let gapNote = '';
  if (prevAttemptIso) {
    const prevAttemptMs = Date.parse(prevAttemptIso);
    if (!Number.isNaN(prevAttemptMs)) {
      const gapMs = startMs - prevAttemptMs;
      const gapSec = Math.round(gapMs / 1000);
      gapNote = gapMs >= SLEEP_GAP_THRESHOLD_MS
        ? ` prev_attempt_gap=${gapSec}s (possible sleep/resume)`
        : ` prev_attempt_gap=${gapSec}s`;
    }
  }
  const prevUpdatedAge = previousStatus?.updated_at
    ? `${Math.round((startMs - Date.parse(previousStatus.updated_at)) / 1000)}s`
    : 'none';
  logger.info(
    `poll start spaces=${spaces.map(s => s.key).join(',')} prev_cache=${previousStatus ? 'yes' : 'no'} prev_updated_age=${prevUpdatedAge}${gapNote}`
  );

  // Track latest outcome per space across attempts
  const results = new Map();
  let pending = [...spaces];
  const maxAttempts = 1 + retryDelaysMs.length;

  for (let attempt = 1; attempt <= maxAttempts && pending.length > 0; attempt++) {
    const nextPending = [];

    for (const s of pending) {
      const spaceStart = nowFn().getTime();
      try {
        const call = await fetchSpaceCall(s.id);
        const elapsedMs = nowFn().getTime() - spaceStart;
        const okAt = nowFn().toISOString();
        results.set(s.key, {
          ok: true,
          space: {
            id: s.id,
            name: s.name,
            short_name: s.short_name,
            url: s.url,
            active_call: call,
            last_success_at: okAt,
            stale: false
          }
        });
        logger.info(
          `space=${s.key} ok attempt=${attempt}/${maxAttempts} ms=${elapsedMs} call=(${summarizeCall(call)})`
        );
      } catch (err) {
        const elapsedMs = nowFn().getTime() - spaceStart;
        const authError = Boolean(checkAuthError(err));
        const details = formatErrorDetails(err);
        const failAt = nowFn().toISOString();
        logger.error(
          `space=${s.key} FAIL attempt=${attempt}/${maxAttempts} auth=${authError} ms=${elapsedMs} err="${details.message}"${details.cause ? ` cause="${details.cause}"` : ''}`
        );

        const prevSpace = previousStatus?.spaces?.[s.key] || null;
        const preservedCall = prevSpace?.active_call ?? null;
        const lastSuccessAt = prevSpace?.last_success_at || previousStatus?.updated_at || null;

        results.set(s.key, {
          ok: false,
          authError,
          preserved: preservedCall !== null,
          details,
          space: {
            id: s.id,
            name: s.name,
            short_name: s.short_name,
            url: s.url,
            error: details.summary,
            error_code: details.code,
            error_at: failAt,
            auth_error: authError,
            stale: true,
            last_success_at: lastSuccessAt,
            active_call: preservedCall
          }
        });

        // Only retry transient (non-auth) failures
        if (!authError) {
          nextPending.push(s);
        }
      }
    }

    pending = nextPending;
    if (pending.length > 0 && attempt <= retryDelaysMs.length) {
      const delayMs = retryDelaysMs[attempt - 1];
      logger.warn(
        `retrying transient failures for [${pending.map(s => s.key).join(', ')}] in ${delayMs}ms (next attempt ${attempt + 1}/${maxAttempts})`
      );
      await sleepFn(delayMs);
    }
  }

  const endDate = nowFn();
  const endIso = endDate.toISOString();
  const totalMs = endDate.getTime() - startMs;

  let okCount = 0;
  let preservedCount = 0;
  let authErrorCount = 0;
  const spacesOut = {};

  for (const s of spaces) {
    const res = results.get(s.key);
    if (!res) continue;
    spacesOut[s.key] = res.space;
    if (res.ok) {
      okCount++;
    } else {
      if (res.authError) authErrorCount++;
      if (res.preserved) {
        preservedCount++;
        const cachedAt = res.space.last_success_at || 'unknown';
        logger.warn(
          `space=${s.key} preserving cached active_call (${summarizeCall(res.space.active_call)}) from=${cachedAt} due to ${res.authError ? 'auth' : 'transient'} error`
        );
      } else {
        logger.warn(
          `space=${s.key} no cached active_call available to preserve`
        );
      }
    }
  }

  // Only advance `updated_at` when at least one space fetched fresh data.
  // When every space failed, keep the previous successful `updated_at` so
  // staleness checks and "Last updated" stay honest.
  const updatedAt = okCount > 0 ? endIso : (previousStatus?.updated_at ?? null);

  const status = {
    updated_at: updatedAt,
    last_attempt_at: endIso,
    spaces: spacesOut
  };

  saveStatusFn(status);

  let renderOk = true;
  if (renderFn) {
    try {
      renderFn();
    } catch (renderErr) {
      renderOk = false;
      const details = formatErrorDetails(renderErr);
      logger.error(`render failed: ${details.summary}`);
    }
  }

  let outcome;
  if (okCount === spaces.length) {
    outcome = 'ok';
  } else if (authErrorCount > 0) {
    outcome = 'auth_error';
  } else if (okCount > 0) {
    outcome = 'partial_cached';
  } else if (preservedCount > 0) {
    outcome = 'cached_fallback';
  } else {
    outcome = 'failed_empty';
  }

  const logMethod = outcome === 'ok' ? 'info' : 'warn';
  logger[logMethod](
    `poll complete outcome=${outcome} ok=${okCount}/${spaces.length} preserved=${preservedCount} auth_errors=${authErrorCount} render_ok=${renderOk} total_ms=${totalMs}`
  );

  return { status, outcome, okCount, preservedCount, authErrorCount, renderOk };
}
