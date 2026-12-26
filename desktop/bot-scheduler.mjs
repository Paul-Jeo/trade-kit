import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {idleBotSchedulerStatus} from '../src/bot-desktop-bridge.ts';
import {BotAutomationEngine} from './bot-automation-engine.mjs';
import {ProviderError} from './bot-tool-loop.mjs';
import {BOT_MAX_BATCH_CANDIDATES, BOT_ORDER_PREFILL_SCHEMA_VERSION, BOT_RENEW_INTERVAL_MS} from '../src/bot-types.ts';

const maxChainedBatches = 4;

export class BotScheduler {
  constructor({runner, session, origin, send, verify, Notification, onNotificationClick, onWorkspaceMutated,
    paused = runner.account.schedulerPaused, renewMs = BOT_RENEW_INTERVAL_MS}) {
    this.runner = runner;
    this.account = runner.account;
    this.session = session;
    this.origin = origin;
    this.send = send;
    this.verify = verify;
    this.renewMs = renewMs;
    this.life = new AbortController();
    this.batches = new Map();
    this.engine = new BotAutomationEngine(this, Notification, onNotificationClick, onWorkspaceMutated);
    this.autoSend = {paused: false, lastSendAt: null, lastSkipReason: '', lastError: ''};
    this.nextSendAt = 0;
    this.failedRetryAt = new Map();
    this.onWorkspaceMutated = onWorkspaceMutated;
    this.status = {...idleBotSchedulerStatus(), available: true, paused};
    this.schedule();
    if (runner.browser) {
      this.sendTimer = setInterval(() => void this.tickAutoSend(), 10000);
      this.sendTimer.unref();
    }
  }

  getAutoSendStatus() {
    return {...this.autoSend, available: Boolean(this.runner.browser && this.account.serverDeviceId && !this.blocked),
      idleSeconds: this.runner.browser?.getSystemIdleTime?.() ?? 0};
  }

  setAutoSendPaused(paused) {
    if (typeof paused !== 'boolean') throw new Error('暂停状态无效');
    this.autoSend.paused = paused;
    return this.getAutoSendStatus();
  }

  async tickAutoSend() {
    const status = this.getAutoSendStatus();
    if (!status.available || status.paused || this.status.paused || this.sending || this.life.signal.aborted ||
        Date.now() < this.nextSendAt) return;
    this.sending = true;
    try {
      await this.verify();
      const now = Date.now();
      if (this.failedRetryAt.size > 100) {
        for (const [k, v] of this.failedRetryAt) if (now >= v.retryAt) this.failedRetryAt.delete(k);
      }
      const candidates = await this.request('/takeover/due-sends', undefined, {method: 'GET'});
      for (const d of candidates) {
        if (this.autoSend.paused || this.status.paused || this.life.signal.aborted) return;
        const retryKey = `${d.sourceKind}:${d.id}:${d.draftVersion}:${d.activityEpoch}`;
        const backoff = this.failedRetryAt.get(retryKey);
        if (backoff && Date.now() < backoff.retryAt) continue;
        if (this.getAutoSendStatus().idleSeconds < (d.takeoverPolicy.idleThresholdSeconds ?? 60)) {
          this.autoSend.lastSkipReason = '业务员操作中，等待空闲';
          continue;
        }
        try {
          const delivered = await this.deliverDraft(d, false);
          if (delivered?.ok || ['confirmed', 'unknown', 'dispatched_unconfirmed'].includes(delivered?.deliveryStatus)) {
            this.failedRetryAt.delete(retryKey);
            break;
          }
          if (delivered?.code === 'high_risk_commercial') {
            this.failedRetryAt.delete(retryKey);
          } else {
            const attempts = (backoff?.attempts ?? 0) + 1;
            const backoffMs = Math.min(600_000, 60_000 * (2 ** Math.min(attempts - 1, 4)));
            this.failedRetryAt.set(retryKey, {attempts, retryAt: Date.now() + backoffMs});
          }
        } catch (error) {
          if (error.status !== 409) throw error;
          this.autoSend.lastSkipReason = '草稿已变化或处于冷却期';
        }
      }
    } catch (error) {
      this.autoSend.lastError = error.message;
    } finally { this.sending = false; }
  }

  async sendReplyDraftNow(input) {
    if (this.sending) return {ok: false, error: '正在发送另一条回复，请稍后再试'};
    if (!this.getAutoSendStatus().available) return {ok: false, error: '请先绑定本机并打开浏览器'};
    this.sending = true;
    try {
      await this.verify();
      return await this.deliverDraft(input, true);
    } catch (error) {
      return {ok: false, error: error.status === 409 ? '草稿已变化或处于冷却期，请刷新后核对' : error.message};
    } finally { this.sending = false; }
  }

  async deliverDraft(input, manual) {
    const {id, sourceKind} = input;
    const version = {sourceKind, expectedDraftVersion: manual ? input.expectedDraftVersion : input.draftVersion,
      expectedActivityEpoch: manual ? input.expectedActivityEpoch : input.activityEpoch};
    const reservePath = '/takeover/reserve-send/' + encodeURIComponent(id);
    const {candidate: d} = await this.request(reservePath, {...version, manual});
    const delivery = new AbortController();
    const recheck = async () => {
      try { return (await this.request(reservePath, {...version, manual, verifyOnly: true})).ok === true; }
      catch { return false; }
    };
    const {jitterMinSeconds = 45, jitterMaxSeconds = 120, idleThresholdSeconds = 60, allowAutoSwitchChat = true,
      guardCommercialRisk = true} = d.takeoverPolicy;
    const canSend = () => !this.life.signal.aborted && !this.blocked && (manual || (!this.autoSend.paused && !this.status.paused));
    let result;
    try {
      if (manual && (input.accountId !== d.accountId || input.text.trim() !== d.draftText.trim() ||
          input.peerJid && input.peerJid !== d.peerJid || input.waJid && input.waJid !== d.waJid)) {
        result = {ok: false, deliveryStatus: 'not_sent', reason: '草稿或会话已变化，请刷新'};
      } else if (!canSend()) {
        result = {ok: false, deliveryStatus: 'not_sent', reason: '自动发送已暂停'};
      } else {
        result = await this.runner.browser.sendChatViaBrowserAutomation({
          releaseSignal: delivery.signal, recheck,
          accountId: d.accountId, platform: d.platform, waJid: d.waJid, peerJid: d.peerJid, text: d.draftText,
          takeoverPolicy: d.takeoverPolicy, idleThresholdSeconds: manual ? 0 : idleThresholdSeconds,
          allowAutoSwitchChat: manual ? input.allowAutoSwitchChat === true : allowAutoSwitchChat, guardCommercialRisk, canSend,
        });
      }
    } catch {
      result = {ok: false, deliveryStatus: 'unknown', reason: '浏览器操作中断，请人工核对是否已发出'};
    }
    const outcome = result.ok ? 'sent' : result.code === 'high_risk_commercial' ? 'blocked_risk'
      : ['unknown', 'dispatched_unconfirmed'].includes(result.deliveryStatus) ? result.deliveryStatus : 'failed';
    const paceNext = () => {
      this.nextSendAt = Date.now() + 1000 * (jitterMinSeconds + Math.random() * (jitterMaxSeconds - jitterMinSeconds));
    };
    if (outcome === 'sent' || outcome === 'unknown' || outcome === 'dispatched_unconfirmed') {
      paceNext();
      this.failedRetryAt.delete(`${sourceKind}:${id}:${version.expectedDraftVersion}:${version.expectedActivityEpoch}`);
    }
    if (result.ok) this.autoSend.lastSendAt = result.sentAt ?? new Date().toISOString();
    this.autoSend.lastSkipReason = result.reason ?? '';
    this.autoSend.lastError = '';
    try {
      await this.request('/takeover/auto-send-result/' + encodeURIComponent(id), {...version, outcome,
        code: result.code, reason: result.reason, sentAt: result.sentAt});
    } catch {
      paceNext();
      this.autoSend.lastError = '未能保存发送回执，请在聊天页核对，不要重复发送';
      return {ok: false, deliveryStatus: 'unknown', error: this.autoSend.lastError};
    } finally {
      delivery.abort();
      this.onWorkspaceMutated?.({scopes: ['chat', 'bots']});
    }
    return {...result, error: result.reason};
  }

  getSchedulerStatus() {
    const deviceId = this.account.serverDeviceId ?? null;
    return {...this.status, serverBound: !!deviceId, deviceId};
  }

  publish(update) {
    if (this.life.signal.aborted) return;
    Object.assign(this.status, update);
    this.send('botSchedulerStatus', this.getSchedulerStatus());
  }

  async request(path, body, {method = 'POST', signal = this.life.signal, proof = this.account.serverProof(), lease} = {}) {
    signal.throwIfAborted();
    const headers = {'Content-Type': 'application/json', Origin: this.origin, ...proof};
    if (lease) {
      headers['X-Bot-Generation'] = String(lease.generation);
      headers['X-Bot-Lease-Token'] = lease.leaseToken;
    }
    const res = await this.session.fetch(this.origin + '/api/bots' + path, {method, headers, body: JSON.stringify(body),
      redirect: 'error', cache: 'no-store', credentials: 'include', signal: AbortSignal.any([signal, AbortSignal.timeout(path.endsWith('/prefill-context') ? 90000 : 15000)])});
    signal.throwIfAborted();
    if (!res.ok) {
      let serverError = '', deviceRequired = false;
      try {
        const parsed = await res.json();
        deviceRequired = parsed?.code === 'DEVICE_REQUIRED';
        if (typeof parsed?.error === 'string' && parsed.error.trim()) serverError = parsed.error.trim();
      } catch {}
      if ((res.status === 401 || (res.status === 403 && deviceRequired)) && !path.endsWith('/release')) {
        this.blocked = true;
        this.stop('cancelled');
      }
      throw Object.assign(new Error(serverError || '整理请求未完成'), {status: res.status, serverError});
    }
    if (res.status === 204) return null;
    const result = await res.json();
    signal.throwIfAborted();
    return result;
  }

  runBotTidyUpNow(input) { return this.engine.trigger(input); }

  async profile(botId, signal) {
    const workspace = await this.request('/workspace', undefined, {method: 'GET', signal});
    return workspace?.bots?.find(p => botId ? p.id === botId : p.presetKind === 'crm');
  }

  async bindServerDevice() {
    if (this.binding) return this.binding;
    this.binding = this.bind().finally(() => { this.binding = null; });
    return this.binding;
  }

  async bind() {
    try {
      if (!this.account.secure || this.account.invalid || this.account.locked) throw new Error();
      this.account.bind();
      const fingerprintShort = this.account.digest.slice(0, 12);
      if (this.account.serverDeviceId) {
        const {policy} = await this.request('/me', undefined, {method: 'GET', proof: null});
        if (policy.allowedDevices.some(d => d.deviceId === this.account.serverDeviceId && Date.parse(d.expiresAt) > Date.now())) {
          return {ok: true, deviceId: this.account.serverDeviceId, fingerprintShort};
        }
      }
      const {device, deviceToken} = await this.request('/devices', {fingerprintShort, label: '本机'}, {proof: null});
      this.life.signal.throwIfAborted();
      this.account.saveServerDevice(device.deviceId, deviceToken);
      this.blocked = false;
      this.publish({lastError: ''});
      this.schedule();
      return {ok: true, deviceId: device.deviceId, fingerprintShort};
    } catch (error) {
      return {ok: false, error: error.serverError || '设备授权失败，请检查安全存储和已绑定设备数量'};
    }
  }

  async savePolicyWithDevice(patch) {
    try {
      if (!this.account.serverDeviceId) {
        const bound = await this.bindServerDevice();
        if (!bound.ok || !this.account.serverDeviceId) {
          return {ok: false, error: bound.error || '设备授权失败，请检查安全存储和已绑定设备数量'};
        }
      }
      const policy = await this.request('/me/policy', patch, {method: 'PATCH'});
      this.stop('paused');
      this.schedule();
      return {ok: true, policy};
    } catch (error) {
      return {ok: false, status: error.status, error: error.serverError || '策略未保存，请刷新后重试'};
    }
  }

  async saveGrantsWithDevice(input) {
    const botId = typeof input?.botId === 'string' ? input.botId.trim() : '';
    if (!botId) return {ok: false, error: 'Bot 参数无效'};
    try {
      if (!this.account.serverDeviceId) {
        const bound = await this.bindServerDevice();
        if (!bound.ok || !this.account.serverDeviceId) {
          return {ok: false, error: bound.error || '设备授权失败，请检查安全存储和已绑定设备数量'};
        }
      }
      const result = await this.request(
        `/profiles/${encodeURIComponent(botId)}/grants`,
        {expectedScopeVersion: input.expectedScopeVersion, coreGrants: input.coreGrants},
        {method: 'PATCH'},
      );
      return {ok: true, bot: result?.bot, scopeVersion: result?.scopeVersion};
    } catch (error) {
      return {ok: false, status: error.status, error: error.serverError || '中台授权未保存，请刷新后重试'};
    }
  }

  async saveTakeoverWithDevice(input) {
    const accountId = typeof input?.accountId === 'string' ? input.accountId.trim() : '';
    if (!accountId) return {ok: false, error: '聊天账号参数无效'};
    try {
      if (!this.account.serverDeviceId) {
        const bound = await this.bindServerDevice();
        if (!bound.ok || !this.account.serverDeviceId) {
          return {ok: false, error: bound.error || '设备授权失败，请检查安全存储和已绑定设备数量'};
        }
      }
      const result = await this.request(
        `/takeover/${encodeURIComponent(accountId)}`,
        {
          expectedVersion: input.expectedVersion,
          takeoverMode: input.takeoverMode,
          ...(input.takeoverBotId !== undefined ? {takeoverBotId: input.takeoverBotId} : {}),
          ...(input.takeoverPolicy !== undefined ? {takeoverPolicy: input.takeoverPolicy} : {}),
        },
        {method: 'PATCH'},
      );
      return {ok: true, account: result?.account};
    } catch (error) {
      return {ok: false, status: error.status, error: error.serverError || '接管设置未保存，请刷新后重试'};
    }
  }

  async triggerOwnRun(input) {
    if (this.manual || this.runner.busy) return {ok: false, code: 'busy', retryable: true, receipts: [], error: '本机正在运行，请稍后重试'};
    if (this.status.paused) return {ok: false, error: '请先恢复整理'};
    if (!['crm_daily', 'order_prefill'].includes(input?.kind)) return {ok: false, error: '任务类型无效'};
    const {operationId, kind, threadId, companyId} = input;
    if (kind === 'order_prefill' && (!threadId || typeof companyId !== 'string' || !companyId.trim())) {
      return {ok: false, error: '请选择单聊和公司'};
    }
    this.manual = true;
    try {
      if (!this.account.serverDeviceId) {
        const bound = await this.bindServerDevice();
        if (!bound.ok) {
          this.manual = false;
          return bound;
        }
      }
      const {run, deduplicated, intakeStats} = await this.request('/runs', {
        operationId, kind, threadId, companyId,
        ...(kind === 'crm_daily' ? {autoSyncUnbound: input.autoSyncUnbound !== false, automationId: input.automationId} : {}),
      });
      if (kind === 'crm_daily' && !deduplicated) {
        this.batches.set(run.id, {number: 1, threadId, automationId: input.automationId,
          autoSyncUnbound: input.autoSyncUnbound !== false, intakeStats});
      }
      this.manual = run.id;
      this.schedule();
      return {ok: true, runId: run.id, deduplicated, ...(intakeStats ? {intakeStats} : {})};
    } catch (error) {
      this.manual = false;
      return {ok: false, error: error.serverError || (kind === 'order_prefill' ? '未能启动单证预填，请检查网络连接与当前聊天状态' : '未能启动整理，请检查网络连接与聊天账号连接状态')};
    }
  }

  async continueCrm(lease, signal, proof) {
    // A different device (or a restarted process) must not start a new chain from a continuation.
    if (!this.batches.has(lease.runId) && lease.slotKey?.startsWith('manual/crm-batch:')) return;
    const batch = this.batches.get(lease.runId) ?? {number: 1, scheduled: lease.trigger === 'scheduled'};
    this.batches.delete(lease.runId);
    if (batch.number >= maxChainedBatches || batch.threadId || this.manual || this.status.paused) return;
    const get = path => this.request(path, undefined, {method: 'GET', signal, proof});
    const run = await get('/runs/' + lease.runId);
    if (run?.state !== 'completed' || run.targetThreadId || run.terminalReason === 'quota_exhausted') return;
    const intake = batch.intakeStats;
    const added = (intake?.createdCustomers ?? 0) + (intake?.matchedCustomers ?? 0);
    if (!(run.remainingCount > 0 || run.completedCount >= BOT_MAX_BATCH_CANDIDATES ||
      batch.number === 1 && added > BOT_MAX_BATCH_CANDIDATES)) return;
    const {policy, quota, killSwitch} = await get('/me');
    if (killSwitch?.disabled || !quota || quota.workspaceUsed >= quota.workspaceLimit ||
      quota.personalAutoUsed >= quota.personalAutoLimit || batch.scheduled && policy?.enabled === false ||
      policy && policy.version !== lease.policyVersion) return;
    // The create endpoint counts follow-on runs as manual, even for a scheduled parent.
    const autoRemaining = quota.personalAutoLimit - quota.personalAutoUsed;
    const budget = Math.min(autoRemaining, (batch.budget ?? Infinity) - run.completedCount);
    if (batch.scheduled && budget < BOT_MAX_BATCH_CANDIDATES) return;
    await this.verify();
    signal.throwIfAborted();
    if (this.manual || this.blocked || this.status.paused || !this.account.serverDeviceId) return;
    const {run: next} = await this.request('/runs', {operationId: 'crm-batch:' + randomUUID(), kind: 'crm_daily',
      automationId: batch.automationId, autoSyncUnbound: batch.autoSyncUnbound ?? false}, {signal, proof});
    this.batches.set(next.id, {...batch, number: batch.number + 1, budget});
  }

  schedule(ms = 0) {
    clearTimeout(this.timer);
    if (this.life.signal.aborted || this.status.paused || this.blocked || !this.account.serverDeviceId || this.active) return;
    this.timer = setTimeout(() => this.tick(), ms);
    this.timer.unref();
  }

  setSchedulerPaused(paused) {
    if (typeof paused !== 'boolean') throw new Error('暂停状态无效');
    if (paused) {
      this.status.paused = true;
      this.stop('paused');
    }
    this.account.schedulerPaused = paused;
    this.account.save(this.account.effort);
    this.status.paused = paused;
    if (!paused) this.schedule();
    this.publish({});
    return this.getSchedulerStatus();
  }

  cancelActiveRun(runId) {
    const activeId = this.lease?.runId ?? this.status.activeRunId ?? null;
    if (runId && activeId && activeId !== runId && this.manual !== runId) {
      return {ok: true, cancelled: false};
    }
    const targetId = runId || activeId || (typeof this.manual === 'string' ? this.manual : null);
    this.manual = false;
    this.batches.clear();
    this.stop('cancelled');
    if (targetId && this.account.serverDeviceId) {
      const proof = this.account.serverProof();
      if (proof) {
        void this.request('/runs/' + encodeURIComponent(targetId) + '/cancel', {},
          {proof, signal: AbortSignal.timeout(3000)})
          .then(() => this.publish({lastSyncAt: new Date().toISOString()})).catch(() => {});
      }
    }
    return {ok: true, cancelled: Boolean(activeId || targetId)};
  }

  stop(reason, errorDetail) {
    clearTimeout(this.timer);
    this.active?.abort(reason);
    clearInterval(this.heartbeat);
    clearTimeout(this.deadline);
    const lease = this.lease;
    this.lease = null;
    if (lease) {
      if (reason === 'cancelled' || reason === 'paused') this.batches.delete(lease.runId);
      void this.request(this.leasePath + '/release', {reason, errorDetail},
        {lease, proof: this.proof, signal: AbortSignal.timeout(3000)})
        .then(() => this.publish({lastSyncAt: new Date().toISOString()})).catch(() => {});
    }
    if (!this.life.signal.aborted) {
      this.publish({activeRunId: null, activeJobId: null, completedCount: 0, totalCount: 0, state: 'idle'});
    }
  }

  dispose(reason = 'cancelled') {
    clearInterval(this.sendTimer);
    this.failedRetryAt.clear();
    this.engine.pendingCommits.clear();
    this.life.abort();
    this.stop(reason);
  }

  async tick() {
    clearTimeout(this.timer);
    if (this.active || this.life.signal.aborted || this.status.paused || this.blocked || !this.account.serverDeviceId) return;
    if (this.runner.browser) void this.tickAutoSend();
    if (this.runner.busy) return this.schedule(1000);
    const controller = this.active = new AbortController();
    const {signal} = controller;
    let next = 30000;
    try {
      this.publish({state: 'claiming'});
      await this.verify();
      signal.throwIfAborted();
      const proof = this.proof = this.account.serverProof();
      if (!proof) throw new Error();
      const claim = await this.engine.claim({signal, proof});
      signal.throwIfAborted();
      if (!claim) {
        this.manual = false;
        return;
      }
      const {lease, task} = claim;
      this.leasePath = (task ? '/tasks/' : '/runs/') + encodeURIComponent(lease.runId);
      this.lease = lease;
      if (this.manual === lease.runId) this.manual = false;
      const call = (path, body) => this.request(this.leasePath + path, body, {signal, proof, lease});
      this.publish({state: 'preparing', activeRunId: lease.runId, lastError: ''});
      let renewing = false;
      this.heartbeat = setInterval(async () => {
        if (renewing || this.lease !== lease) return;
        renewing = true;
        try {
          await this.verify();
          if (this.lease !== lease) return;
          await call('/renew', {stage: this.status.state});
        } catch {
          if (!signal.aborted && this.lease === lease) this.stop('retry_later');
        } finally { renewing = false; }
      }, this.renewMs);
      const retry = async (path, body) => {
        try { return await call(path, body); }
        catch (error) {
          if (error.status || signal.aborted) throw error;
          return call(path, body);
        }
      };
      if (this.runner.busy) return this.stop('retry_later');
      if (task) {
        this.deadline = setTimeout(() => this.stop('retry_later', '后台任务超时'), 180000);
        await this.engine.execute(lease, retry, signal);
        next = 1000;
        return;
      }
      let profile;
      if (lease.kind === 'order_prefill') {
        const operationId = randomUUID();
        const ctx = await retry('/prefill-context', {operationId});
        if (ctx?.status !== 'ready' || ctx.runId !== lease.runId || ctx.schemaVersion !== BOT_ORDER_PREFILL_SCHEMA_VERSION) {
          throw new Error('预填上下文无效');
        }
        await this.verify();
        signal.throwIfAborted();
        this.publish({state: 'running'});
        profile = await this.profile(null, signal);
        const result = await this.runner.runOrderPrefill({payload: ctx.payload, effort: this.account.effort, signal, profile});
        signal.throwIfAborted();
        this.publish({state: 'committing'});
        const receipt = await retry('/prefill-commit', {operationId, result, contextDigest: ctx.contextDigest, schemaVersion: ctx.schemaVersion});
        if (receipt?.runId !== lease.runId) throw new Error('预填回执无效');
        if (receipt.appliedQuoteId) this.onWorkspaceMutated?.({
          opId: operationId, at: receipt.committedAt || new Date().toISOString(),
          mutatedScopes: ['workspace', 'bots'], workspaceRevision: receipt.workspaceRevision,
        });
        this.lease = null;
        await this.engine.afterCommit(profile, lease, false, signal);
        next = 1000;
        return;
      }
      let expectedStep = lease.stepSeq;
      let batchSupported = typeof this.runner.runCrmBatchExtraction === 'function';
      const finishCrm = async () => {
        clearInterval(this.heartbeat);
        this.lease = null;
        if (lease.kind === 'crm_daily' && expectedStep > 0) {
          await this.engine.afterCommit(profile, lease, false, signal);
          try {
            await this.continueCrm(lease, signal, proof);
          } catch {
            this.batches.delete(lease.runId);
          }
        } else this.batches.delete(lease.runId);
        next = 1000;
      };
      for (;;) {
        signal.throwIfAborted();
        if (this.runner.busy) return this.stop('device_busy');
        this.publish({state: 'preparing', activeJobId: null});
        const operationId = randomUUID();
        if (batchSupported) {
          let batchCtx = null;
          try {
            batchCtx = await call('/extract-context-batch', {operationId, expectedStep, maxItems: 8});
          } catch (err) {
            if (err?.status === 404 || err?.status === 405) {
              batchSupported = false;
            } else {
              throw err;
            }
          }
          if (batchSupported) {
            if (batchCtx?.status === 'done') {
              await finishCrm();
              break;
            }
            if (batchCtx?.status === 'skipped') {
              if (batchCtx.stepSeq !== expectedStep + 1) throw new Error();
              expectedStep = batchCtx.stepSeq;
              continue;
            }
            if (batchCtx?.status === 'ready' && Array.isArray(batchCtx.items) && batchCtx.items.length > 0) {
              if (batchCtx.stepSeq !== expectedStep + 1) throw new Error();
              expectedStep = batchCtx.stepSeq;
              profile ??= await this.profile(null, signal);
              await this.verify();
              if (this.runner.busy) return this.stop('retry_later');
              let completedCount = Number(batchCtx.completedCount ?? 0);
              const totalCount = Number(batchCtx.totalCount ?? (completedCount + batchCtx.items.length));
              this.publish({
                state: 'running',
                activeJobId: batchCtx.items[0].jobId,
                completedCount,
                totalCount,
              });
              let batchMap = new Map();
              if (batchCtx.items.length === 1) {
                const only = batchCtx.items[0];
                const res = await this.runner.runCrmExtraction({
                  payload: only.payload,
                  effort: this.account.effort,
                  signal,
                  profile,
                });
                batchMap.set(only.jobId, res);
              } else {
                try {
                  batchMap = await this.runner.runCrmBatchExtraction({
                    items: batchCtx.items,
                    effort: this.account.effort,
                    signal,
                    profile,
                  });
                } catch (err) {
                  if (signal.aborted) throw err;
                  batchMap = new Map();
                }
              }
              signal.throwIfAborted();
              for (const item of batchCtx.items) {
                signal.throwIfAborted();
                const path = '/jobs/' + item.jobId;
                let result = batchMap.get(item.jobId);
                if (!result) {
                  this.publish({state: 'running', activeJobId: item.jobId, completedCount, totalCount});
                  result = await this.runner.runCrmExtraction({
                    payload: item.payload,
                    effort: this.account.effort,
                    signal,
                    profile,
                  });
                }
                signal.throwIfAborted();
                this.publish({state: 'committing', activeJobId: item.jobId, completedCount, totalCount});
                const commitBody = {
                  operationId: item.operationId,
                  result,
                  contextDigest: item.contextDigest,
                  schemaVersion: batchCtx.schemaVersion,
                };
                try {
                  await retry(path + '/extract-commit', commitBody);
                } catch (commitErr) {
                  if (commitErr?.status === 422 && batchMap.has(item.jobId) && batchCtx.items.length > 1) {
                    // Fallback once to single-thread extraction if batch item violated strict quote/evidence checks.
                    this.publish({state: 'running', activeJobId: item.jobId, completedCount, totalCount});
                    const singleResult = await this.runner.runCrmExtraction({
                      payload: item.payload,
                      effort: this.account.effort,
                      signal,
                      profile,
                    });
                    signal.throwIfAborted();
                    this.publish({state: 'committing', activeJobId: item.jobId, completedCount, totalCount});
                    await retry(path + '/extract-commit', {
                      operationId: item.operationId,
                      result: singleResult,
                      contextDigest: item.contextDigest,
                      schemaVersion: batchCtx.schemaVersion,
                    });
                  } else {
                    throw commitErr;
                  }
                }
                completedCount += 1;
                this.publish({completedCount, totalCount});
              }
              continue;
            }
            // Mock servers or older servers without batch support return an unrecognized shape.
            batchSupported = false;
          }
        }
        let ctx;
        do {
          ctx = await call('/extract-context', {operationId, expectedStep});
          if (ctx?.status === 'preparing') await delay(ctx.retryAfterMs, undefined, {signal});
        } while (ctx?.status === 'preparing');
        if (!ctx) {
          await finishCrm();
          break;
        }
        if (ctx.stepSeq !== expectedStep + 1) throw new Error();
        expectedStep = ctx.stepSeq;
        if (ctx.status === 'skipped') {
          continue;
        }
        if (ctx.status !== 'ready') throw new Error();
        const path = '/jobs/' + ctx.jobId;
        profile ??= await this.profile(null, signal);
        await this.verify();
        if (this.runner.busy) return this.stop('retry_later');
        await call(path + '/start', {});
        signal.throwIfAborted();
        this.publish({state: 'running', activeJobId: ctx.jobId});
        const result = await this.runner.runCrmExtraction({payload: ctx.payload, effort: this.account.effort, signal, profile});
        signal.throwIfAborted();
        this.publish({state: 'committing'});
        const body = {operationId, result, contextDigest: ctx.contextDigest, schemaVersion: ctx.schemaVersion};
        await retry(path + '/extract-commit', body);
      }
    } catch (error) {
      if (!signal.aborted) {
        if (error?.code === 'busy' || error?.code === 'cancelled') {
          this.stop(error.code === 'busy' ? 'device_busy' : 'cancelled', error.message);
          return;
        }
        const errorDetail = error instanceof ProviderError ? error.message.slice(0, 300)
          : error?.serverError ? String(error.serverError).slice(0, 300)
            : '本机整理中断，请检查网络、设备授权和登录状态';
        const deterministicTaskFailure = this.leasePath?.startsWith('/tasks/')
          && [400, 422].includes(error?.status);
        this.stop(deterministicTaskFailure ? 'failed' : 'retry_later', errorDetail);
        this.publish({state: 'error', lastError: errorDetail});
      }
    } finally {
      clearInterval(this.heartbeat);
      clearTimeout(this.deadline);
      if (this.lease) this.stop('paused');
      this.active = this.proof = null;
      if (!signal.aborted) {
        this.publish({
          state: 'idle',
          activeRunId: null,
          activeJobId: null,
          completedCount: 0,
          totalCount: 0,
          lastSyncAt: new Date().toISOString(),
        });
      }
      this.schedule(this.manual ? 1000 : next);
    }
  }
}
