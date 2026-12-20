import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {idleBotSchedulerStatus} from '../src/bot-desktop-bridge.ts';
import {BOT_MAX_BATCH_CANDIDATES, BOT_ORDER_PREFILL_SCHEMA_VERSION, BOT_RENEW_INTERVAL_MS} from '../src/bot-types.ts';

const maxChainedBatches = 4;

export class BotScheduler {
  constructor({runner, session, origin, send, verify, paused = runner.account.schedulerPaused, renewMs = BOT_RENEW_INTERVAL_MS}) {
    this.runner = runner;
    this.account = runner.account;
    this.session = session;
    this.origin = origin;
    this.send = send;
    this.verify = verify;
    this.renewMs = renewMs;
    this.life = new AbortController();
    this.batches = new Map();
    this.status = {...idleBotSchedulerStatus(), available: true, paused};
    this.schedule();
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
      if ([401, 403].includes(res.status) && !path.endsWith('/release')) {
        this.blocked = true;
        this.stop('cancelled');
      }
      throw Object.assign(new Error('整理请求未完成'), {status: res.status});
    }
    if (res.status === 204) return null;
    const result = await res.json();
    signal.throwIfAborted();
    return result;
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
    } catch {
      return {ok: false, error: '设备授权失败，请检查安全存储和已绑定设备数量'};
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
      return {ok: false, status: error.status, error: '策略未保存，请刷新后重试'};
    }
  }

  async triggerOwnRun(input) {
    if (!this.account.serverDeviceId || this.status.paused || this.manual) return {ok: false, error: '请先绑定设备并恢复整理，或等待手动任务完成'};
    if (!['crm_daily', 'order_prefill'].includes(input?.kind)) return {ok: false, error: '任务类型无效'};
    const {operationId, kind, threadId, companyId} = input;
    if (kind === 'order_prefill' && (!threadId || typeof companyId !== 'string' || !companyId.trim())) {
      return {ok: false, error: '请选择单聊和公司'};
    }
    this.manual = true;
    try {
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
    } catch {
      this.manual = false;
      return {ok: false, error: '未能启动整理，请检查账号授权'};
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

  stop(reason) {
    clearTimeout(this.timer);
    this.active?.abort(reason);
    clearInterval(this.heartbeat);
    const lease = this.lease;
    this.lease = null;
    if (lease) {
      if (reason === 'cancelled' || reason === 'paused') this.batches.delete(lease.runId);
      void this.request('/runs/' + lease.runId + '/release', {reason},
        {lease, proof: this.proof, signal: AbortSignal.timeout(3000)})
        .then(() => this.publish({lastSyncAt: new Date().toISOString()})).catch(() => {});
    }
    if (!this.life.signal.aborted) this.publish({activeRunId: null, activeJobId: null, state: 'idle'});
  }

  dispose(reason = 'cancelled') {
    this.life.abort();
    this.stop(reason);
  }

  async tick() {
    clearTimeout(this.timer);
    if (this.active || this.life.signal.aborted || this.status.paused || this.blocked || !this.account.serverDeviceId) return;
    const controller = this.active = new AbortController();
    const {signal} = controller;
    let next = 30000;
    try {
      this.publish({state: 'claiming', lastError: ''});
      await this.verify();
      signal.throwIfAborted();
      const proof = this.proof = this.account.serverProof();
      if (!proof) throw new Error();
      const lease = await this.request('/claim', {autoSyncUnbound: true}, {signal, proof});
      signal.throwIfAborted();
      if (!lease) {
        this.manual = false;
        return;
      }
      this.lease = lease;
      if (this.manual === lease.runId) this.manual = false;
      const call = (path, body) => this.request('/runs/' + lease.runId + path, body, {signal, proof, lease});
      this.publish({state: 'preparing', activeRunId: lease.runId});
      this.heartbeat = setInterval(async () => {
        try {
          await this.verify();
          await call('/renew', {stage: this.status.state});
        } catch {
          if (!signal.aborted && this.lease === lease) this.stop('retry_later');
        }
      }, this.renewMs);
      const retry = async (path, body) => {
        try { return await call(path, body); }
        catch (error) {
          if (error.status || signal.aborted) throw error;
          return call(path, body);
        }
      };
      if (lease.kind === 'order_prefill') {
        const operationId = randomUUID();
        const ctx = await retry('/prefill-context', {operationId});
        if (ctx?.status !== 'ready' || ctx.runId !== lease.runId || ctx.schemaVersion !== BOT_ORDER_PREFILL_SCHEMA_VERSION) {
          throw new Error('预填上下文无效');
        }
        await this.verify();
        signal.throwIfAborted();
        this.publish({state: 'running'});
        const result = await this.runner.runOrderPrefill({payload: ctx.payload, effort: this.account.effort, signal});
        signal.throwIfAborted();
        this.publish({state: 'committing'});
        const receipt = await retry('/prefill-commit', {operationId, result, contextDigest: ctx.contextDigest, schemaVersion: ctx.schemaVersion});
        if (receipt?.runId !== lease.runId) throw new Error('预填回执无效');
        this.lease = null;
        next = 1000;
        return;
      }
      let expectedStep = lease.stepSeq;
      for (;;) {
        signal.throwIfAborted();
        this.publish({state: 'preparing', activeJobId: null});
        const operationId = randomUUID();
        let ctx;
        do {
          ctx = await call('/extract-context', {operationId, expectedStep});
          if (ctx?.status === 'preparing') await delay(ctx.retryAfterMs, undefined, {signal});
        } while (ctx?.status === 'preparing');
        if (!ctx) {
          clearInterval(this.heartbeat);
          this.lease = null;
          if (lease.kind === 'crm_daily' && expectedStep > 0) {
            try {
              await this.continueCrm(lease, signal, proof);
            } catch {
              this.batches.delete(lease.runId);
            }
          } else this.batches.delete(lease.runId);
          next = 1000;
          break;
        }
        if (ctx.stepSeq !== expectedStep + 1) throw new Error();
        expectedStep = ctx.stepSeq;
        if (ctx.status === 'skipped') {
          continue;
        }
        if (ctx.status !== 'ready') throw new Error();
        const path = '/jobs/' + ctx.jobId;
        await this.verify();
        await call(path + '/start', {});
        signal.throwIfAborted();
        this.publish({state: 'running', activeJobId: ctx.jobId});
        const result = await this.runner.runCrmExtraction({payload: ctx.payload, effort: this.account.effort, signal});
        signal.throwIfAborted();
        this.publish({state: 'committing'});
        const body = {operationId, result, contextDigest: ctx.contextDigest, schemaVersion: ctx.schemaVersion};
        await retry(path + '/extract-commit', body);
      }
    } catch {
      if (!signal.aborted) {
        this.stop('retry_later');
        this.publish({state: 'error', lastError: '本机整理中断，请检查网络、设备授权和登录状态'});
      }
    } finally {
      clearInterval(this.heartbeat);
      if (this.lease) this.stop('paused');
      this.active = this.proof = null;
      if (!signal.aborted) this.publish({state: 'idle', activeRunId: null, activeJobId: null, lastSyncAt: new Date().toISOString()});
      this.schedule(this.manual ? 1000 : next);
    }
  }
}
