import {zaloOrigin} from './boundaries.mjs';

export const ZALO_RECOVERY_DEFAULTS = Object.freeze({
  initialLoadGraceMs: 8000,
  blankSustainMs: 4000,
  kickedSustainMs: 2500,
  cooldownMs: 15000,
  maxAutoAttempts: 3,
  attemptWindowMs: 5 * 60 * 1000,
});

export function shouldIgnoreZaloLoadFailure(info) {
  if (!info || typeof info !== 'object') return true;
  if (info.isMainFrame === false) return true;
  const code = Number(info.errorCode);
  const desc = typeof info.errorDescription === 'string' ? info.errorDescription : '';
  if (code === -3 || desc === 'ERR_ABORTED') return true;
  return false;
}

export function classifyZaloPageHealth(snapshot) {
  const waState = snapshot?.waState;
  const health = snapshot?.pageHealth;
  if (waState === 'ready' || waState === 'qr' || waState === 'login') {
    return 'healthy';
  }
  if (!health || typeof health !== 'object') {
    return 'loading';
  }
  if (health.hasChatUi || health.hasQr || health.hasLoginForm) {
    return 'healthy';
  }
  if (health.hasKickedNotice) {
    return 'kicked';
  }
  const textLen = Number.isFinite(health.visibleTextLength) ? health.visibleTextLength : 0;
  const rootChildren = Number.isFinite(health.rootChildCount) ? health.rootChildCount : 0;
  const readyState = typeof health.readyState === 'string' ? health.readyState : '';
  if (health.origin === 'about:blank') {
    return 'blank';
  }
  if (!health.hasLoadingIndicator && textLen === 0 && (readyState === 'complete' || rootChildren === 0)) {
    return 'blank';
  }
  return 'loading';
}

export function createZaloRecoveryTracker(options = {}) {
  const cfg = {
    initialLoadGraceMs: options.initialLoadGraceMs ?? ZALO_RECOVERY_DEFAULTS.initialLoadGraceMs,
    blankSustainMs: options.blankSustainMs ?? ZALO_RECOVERY_DEFAULTS.blankSustainMs,
    kickedSustainMs: options.kickedSustainMs ?? ZALO_RECOVERY_DEFAULTS.kickedSustainMs,
    cooldownMs: options.cooldownMs ?? ZALO_RECOVERY_DEFAULTS.cooldownMs,
    maxAutoAttempts: options.maxAutoAttempts ?? ZALO_RECOVERY_DEFAULTS.maxAutoAttempts,
    attemptWindowMs: options.attemptWindowMs ?? ZALO_RECOVERY_DEFAULTS.attemptWindowMs,
  };
  const clock = typeof options.now === 'function' ? options.now : () => Date.now();

  let lastLoadAt = clock();
  let unhealthySince = null;
  let unhealthyKind = null;
  let lastAttemptAt = null;
  let attemptTimestamps = [];
  let exhausted = false;
  let everReady = false;

  function pruneAttempts(now) {
    const cutoff = now - cfg.attemptWindowMs;
    attemptTimestamps = attemptTimestamps.filter(ts => ts > cutoff);
    if (attemptTimestamps.length < cfg.maxAutoAttempts) {
      exhausted = false;
    }
  }

  function noteNavigationStart(now = clock()) {
    lastLoadAt = now;
    unhealthySince = null;
    unhealthyKind = null;
  }

  function noteHealthy(now = clock()) {
    unhealthySince = null;
    unhealthyKind = null;
    attemptTimestamps = [];
    lastAttemptAt = null;
    exhausted = false;
    return {now};
  }

  function resetForManualAction(now = clock()) {
    noteHealthy(now);
    lastLoadAt = now;
  }

  function consumeAutoAttempt(kind, now) {
    pruneAttempts(now);
    if (lastAttemptAt !== null && now - lastAttemptAt < cfg.cooldownMs) {
      return {
        action: 'cooldown',
        status: kind,
        retryAfterMs: cfg.cooldownMs - (now - lastAttemptAt),
        attemptsUsed: attemptTimestamps.length,
        maxAutoAttempts: cfg.maxAutoAttempts,
      };
    }
    if (attemptTimestamps.length >= cfg.maxAutoAttempts) {
      exhausted = true;
      return {
        action: 'exhausted',
        status: kind,
        attemptsUsed: attemptTimestamps.length,
        maxAutoAttempts: cfg.maxAutoAttempts,
        message: 'Zalo 页面多次异常，请点击「刷新页面」或「重新扫码」',
      };
    }
    attemptTimestamps.push(now);
    lastAttemptAt = now;
    lastLoadAt = now;
    unhealthySince = null;
    unhealthyKind = null;
    const notice = kind === 'kicked'
      ? '检测到 Zalo 已离线，正在自动重新加载登录页…'
      : '检测到 Zalo 页面异常或白屏，正在自动恢复…';
    return {
      action: 'reload',
      status: kind,
      attempt: attemptTimestamps.length,
      attemptsUsed: attemptTimestamps.length,
      maxAutoAttempts: cfg.maxAutoAttempts,
      targetUrl: zaloOrigin,
      notice,
    };
  }

  function evaluateObservation(snapshot, now = clock()) {
    const status = classifyZaloPageHealth(snapshot);
    if (status === 'healthy') {
      if (snapshot?.waState === 'ready') everReady = true;
      noteHealthy(now);
      return {
        action: 'none',
        status: 'healthy',
        attemptsUsed: 0,
        maxAutoAttempts: cfg.maxAutoAttempts,
      };
    }
    if (status === 'loading') {
      unhealthySince = null;
      unhealthyKind = null;
      return {
        action: 'none',
        status: 'loading',
        attemptsUsed: attemptTimestamps.length,
        maxAutoAttempts: cfg.maxAutoAttempts,
      };
    }

    if (now - lastLoadAt < cfg.initialLoadGraceMs) {
      return {
        action: 'wait',
        status,
        reason: 'load_grace',
        attemptsUsed: attemptTimestamps.length,
        maxAutoAttempts: cfg.maxAutoAttempts,
      };
    }

    if (unhealthyKind !== status || unhealthySince === null) {
      unhealthyKind = status;
      unhealthySince = now;
      return {
        action: 'wait',
        status,
        reason: 'sustaining',
        attemptsUsed: attemptTimestamps.length,
        maxAutoAttempts: cfg.maxAutoAttempts,
      };
    }

    const sustainRequired = status === 'kicked' ? cfg.kickedSustainMs : cfg.blankSustainMs;
    if (now - unhealthySince < sustainRequired) {
      return {
        action: 'wait',
        status,
        reason: 'sustaining',
        attemptsUsed: attemptTimestamps.length,
        maxAutoAttempts: cfg.maxAutoAttempts,
      };
    }

    return consumeAutoAttempt(status, now);
  }

  function evaluateProcessFailure(kind = 'did-fail-load', now = clock()) {
    return consumeAutoAttempt(kind, now);
  }

  function getState() {
    return {
      lastLoadAt,
      unhealthySince,
      unhealthyKind,
      lastAttemptAt,
      attemptsUsed: attemptTimestamps.length,
      maxAutoAttempts: cfg.maxAutoAttempts,
      exhausted,
      everReady,
    };
  }

  return {
    noteNavigationStart,
    noteHealthy,
    resetForManualAction,
    evaluateObservation,
    evaluateProcessFailure,
    getState,
  };
}

export function resolveSlotAccountLabel({alias = '', accountName = ''} = {}) {
  const cleanAlias = typeof alias === 'string' ? alias.trim() : '';
  if (cleanAlias) return cleanAlias;
  const cleanName = typeof accountName === 'string' ? accountName.trim() : '';
  return cleanName;
}

export function shouldSyncAccountLabel({cachedAccount, label, isMeta = false, hasCustomAlias = false} = {}) {
  const cleanLabel = typeof label === 'string' ? label.trim() : '';
  if (!cleanLabel) return false;
  const cachedLabel = typeof cachedAccount?.label === 'string' ? cachedAccount.label.trim() : '';
  if (!cachedLabel) return true;
  if ((isMeta || hasCustomAlias) && cachedLabel !== cleanLabel) return true;
  return false;
}
