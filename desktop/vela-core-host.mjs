import {randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {BOT_CHAT_TURN_TIMEOUT_MS} from '../src/bot-types.ts';
import {once} from 'node:events';
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createConnection, createServer} from 'node:net';
import {join} from 'node:path';
import {VELA_BROWSER_TOOL_DEFINITIONS, VELA_CORE_TOOL_DEFINITIONS, isVelaBrowserToolName,
  VELA_CORE_HTTP_TIMEOUT_MS, VELA_CORE_MAX_FRAME_BYTES} from '../src/bot-tools.ts';
import {grantedTools} from './bot-capabilities.mjs';
import {ProviderError, toolBudget} from './bot-tool-loop.mjs';
import {frames, sendFrame} from './vela-core-stdio.mjs';

export async function probeCoreChannel(env, signal) {
  const ticket = readFileSync(env.VELA_CORE_TICKET).toString('hex');
  const socket = createConnection({path: env.VELA_CORE_PIPE, signal});
  try {
    await once(socket, 'connect', {signal});
    const reader = frames(socket);
    sendFrame(socket, {seq: 1, ticket});
    if (!(await reader.next()).value?.ok) throw new ProviderError('连接验证失败');
    sendFrame(socket, {seq: 2, method: 'tools/list'});
    if (!(await reader.next()).value?.result?.tools?.length) throw new ProviderError('没有可用的业务工具');
  } finally {
    socket.destroy();
  }
}

export async function listenCore(tmp, core) {
  const ticket = randomBytes(32);
  const ticketPath = join(tmp, 'core-' + randomUUID());
  const dir = process.platform === 'win32' ? null : mkdtempSync('/tmp/vela-');
  const pipe = dir ? join(dir, 's') : '\\\\.\\pipe\\vela-core-' + randomUUID();
  const clients = new Set();
  let consumed = false;
  const server = createServer(socket => {
    clients.add(socket);
    socket.setTimeout(15000, () => socket.destroy());
    socket.once('close', () => clients.delete(socket));
    handle(socket).catch(() => socket.destroy());
  });
  server.maxConnections = 4;
  const expiry = setTimeout(() => {
    if (!consumed) {
      core.disconnected?.();
      close();
    }
  }, 15000);
  expiry.unref();
  function close() {
    clearTimeout(expiry);
    consumed = true;
    for (const client of clients) client.destroy();
    if (server.listening) server.close();
    rmSync(ticketPath, {force: true});
    if (dir) rmSync(dir, {recursive: true, force: true});
  }

  async function handle(socket) {
    let seq = 0;
    for await (const frame of frames(socket, VELA_CORE_MAX_FRAME_BYTES)) {
      if (seq && frame.error?.data?.code === 'limit') {
        sendFrame(socket, {seq: ++seq, error: frame.error});
        continue;
      }
      if (frame.seq !== ++seq) break;
      if (seq === 1) {
        if (consumed || typeof frame.ticket !== 'string' || !/^[a-f0-9]{64}$/.test(frame.ticket)
          || !timingSafeEqual(ticket, Buffer.from(frame.ticket, 'hex'))) break;
        consumed = true;
        clearTimeout(expiry);
        rmSync(ticketPath, {force: true});
        socket.setTimeout(0);
        sendFrame(socket, {seq, ok: true});
        continue;
      }
      if (frame.method === 'tools/list') {
        core.ready();
        sendFrame(socket, {seq, result: {tools: core.definitions.map(({name, description, inputSchema}) => ({name, description, inputSchema}))}});
      } else if (frame.method === 'tools/call') {
        try {
          const text = await core.call(JSON.stringify(frame.id), frame.params?.name, frame.params?.arguments ?? {});
          core.ready();
          sendFrame(socket, {seq, result: {content: [{type: 'text', text}]}});
        } catch (error) {
          const {code = 'error', versions, retryAfterSec} = error instanceof ProviderError ? error : {};
          sendFrame(socket, {seq, error: {code: -32602, data: {code, versions, retryAfterSec},
            message: error instanceof ProviderError ? error.message : '工具调用失败，请检查授权和参数'}});
        }
      } else break;
    }
    socket.destroy();
  }

  try {
    if (dir) chmodSync(dir, 0o700);
    writeFileSync(ticketPath, ticket, {flag: 'wx', mode: 0o600});
    server.listen(pipe);
    await once(server, 'listening');
    if (dir) chmodSync(pipe, 0o600);
    return {close, server: {command: process.execPath, args: [join(import.meta.dirname, 'vela-core-stdio.mjs')],
      env: {ELECTRON_RUN_AS_NODE: '1', VELA_CORE_PIPE: pipe, VELA_CORE_TICKET: ticketPath}}};
  } catch (error) { close(); throw error; }
}

async function dispatchBrowserTool(browser, name, args, {workDir, allowChatReply, replyAccounts}) {
  if (!browser) throw new ProviderError('当前环境未启用 Vela 内置浏览器');
  if (name === 'vela_browser_spaces') return browser.listSpaces();
  if (name === 'vela_browser_open') return browser.openPage(args);
  if (name === 'vela_browser_snapshot') return browser.snapshot(args);
  if (name === 'vela_browser_batch') return browser.runBatch({...args, workDir});
  if (name === 'vela_browser_screenshot') return browser.screenshot({...args, workDir});
  if (name === 'vela_browser_close') return browser.closeSpace(args);
  if (name === 'vela_browser_chat_reply') {
    if (!allowChatReply) {
      return {ok: false, code: 'chat_reply_disabled', reason: '当前 Bot 未开启聊天视图附着发信权限，请改用待审核草稿或在完全访问模式下显式授权'};
    }
    const {accountId, platform, waJid, peerJid, text} = args;
    const account = replyAccounts?.find(a => a.accountId === accountId);
    if (replyAccounts && !account) throw new ProviderError('该聊天账号未授权浏览器回复');
    return browser.sendChatViaBrowserAutomation({accountId, platform, waJid, peerJid, text,
      takeoverPolicy: account?.takeoverPolicy, guardCommercialRisk: account?.takeoverPolicy.guardCommercialRisk !== false});
  }
  throw new ProviderError('未知的浏览器工具');
}

export async function openCoreHost({
  session, origin, account, input, signal, update, tmp, native = true, lease, onReady, onHealth,
  ensureDeviceBound, onWorkspaceMutated, receipts = [],
  useCoreMcp = true, browser = null, allowBrowserTools = false, allowChatBrowserReply = false, workDir = null,
}) {
  const controller = new AbortController();
  const lifetime = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(BOT_CHAT_TURN_TIMEOUT_MS)]);
  let grantToken = null;
  let post = null;
  const definitions = [];
  let writeMode = input.coreGrants?.writeMode ?? input.writeMode;
  if (useCoreMcp) {
    if (ensureDeviceBound && (!account.serverDeviceId || !account.serverProof())) {
      const bound = await ensureDeviceBound();
      if (bound?.ok === false) throw new ProviderError('本机设备绑定失败，请重新授权', {code: 'auth'});
    }
    const proof = account.serverProof();
    if (!proof || !input.botId) throw new ProviderError('请先绑定本机设备并保存 Bot 的中台授权');
    const headers = {'Content-Type': 'application/json', Origin: origin, ...proof};
    if (lease) {
      headers['X-Bot-Lease-Token'] = lease.leaseToken;
      headers['X-Bot-Generation'] = String(lease.generation);
    }
    post = async (action, body) => {
      const deadline = AbortSignal.timeout(VELA_CORE_HTTP_TIMEOUT_MS);
      const requestSignal = action === 'close' ? deadline : AbortSignal.any([lifetime, deadline]);
      requestSignal.throwIfAborted();
      const res = await session.fetch(origin + '/api/bots/core/' + action, {method: 'POST', headers,
        credentials: 'include', redirect: 'error', cache: 'no-store', body: JSON.stringify(body), signal: requestSignal});
      if (!res.ok) {
        const details = await res.json?.().catch(() => null);
        const {code, versions, retryAfterSec} = details ?? {};
        throw new ProviderError('中台访问失败，请检查设备和 Bot 授权后重试',
          {code: code ?? 'error', versions, retryAfterSec, status: res.status});
      }
      return res.status === 204 ? null : res.json();
    };
    const manual = input.purpose === 'manual_automation' || input.chatId?.startsWith('auto:');
    const purpose = lease?.kind ?? (manual ? 'manual_automation' : 'chat');
    const grant = await post('open', {botId: input.botId, purpose, chatId: purpose === 'chat' ? input.chatId : undefined,
      runId: lease?.runId, expectedScopeVersion: input.expectedScopeVersion ?? input.scopeVersion,
      expectedProfileVersion: input.expectedProfileVersion ?? input.profileVersion});
    grantToken = grant?.grantToken ?? null;
    if (!grantToken) throw new ProviderError('未能获取中台授权');
    const allowed = new Set((grant.tools ?? grant.allowedTools ?? []).map(t => t.name ?? t));
    const local = VELA_CORE_TOOL_DEFINITIONS.filter(x => allowed.has(x.name));
    writeMode ??= grant.writeMode ?? (local.some(d => d.access === 'write') ? 'direct' : 'propose');
    if (grant.writeMode === 'propose') writeMode = 'propose';
    definitions.push(...grantedTools(input.coreGrants, writeMode, local));
  }
  if (allowBrowserTools && browser) {
    for (const def of VELA_BROWSER_TOOL_DEFINITIONS) {
      if (def.name === 'vela_browser_chat_reply' && allowChatBrowserReply !== true) continue;
      definitions.push(def);
    }
  }
  let connection, closing;
  function close() {
    if (!closing) {
      lifetime.removeEventListener('abort', close);
      controller.abort();
      connection?.close();
      closing = grantToken && post ? post('close', {grantToken}).catch(() => {}) : Promise.resolve();
    }
    return closing;
  }
  lifetime.addEventListener('abort', close, {once: true});
  try {
    lifetime.throwIfAborted();
    if (!definitions.length) throw new ProviderError('当前 Bot 没有获准使用的内置工具');
    const call = toolBudget(definitions, async (tool, args, opId) => {
      if (isVelaBrowserToolName(tool)) {
        const result = await dispatchBrowserTool(browser, tool, args,
          {workDir, allowChatReply: allowChatBrowserReply, replyAccounts: input.replyAccounts});
        lifetime.throwIfAborted();
        return {v: 1, trust: 'untrusted_external_content', data: result};
      }
      const body = {grantToken, tool, args, opId};
      let response;
      try { response = await post('call', body); }
      catch (error) {
        if (lifetime.aborted) throw error;
        if (error instanceof ProviderError) {
          if (error.status >= 500 || error.status === 401) onHealth?.(false);
          throw error;
        }
        try { response = await post('call', body); }
        catch (retryError) {
          if (!lifetime.aborted) onHealth?.(false);
          throw retryError;
        }
      }
      const {receipt, mutatedScopes = receipt?.mutatedScopes, workspaceRevision = receipt?.workspaceRevision,
        versions = receipt?.versions} = response;
      if (receipt) receipts.push(receipt);
      if (definitions.some(d => d.name === tool && d.access === 'write') && receipt?.status === 'committed'
        && mutatedScopes?.length && !args.dryRun) {
        const numericVersions = versions && Object.fromEntries(Object.entries(versions).filter(([, v]) => Number.isSafeInteger(v)));
        try {
          await onWorkspaceMutated?.({opId, tool, mutatedScopes, workspaceRevision, versions: numericVersions, at: new Date().toISOString()});
        } catch { console.warn('中台变更已提交，工作区刷新通知失败'); }
      }
      lifetime.throwIfAborted();
      return response;
    }, update, lease?.runId);
    let ready = !native;
    const core = {definitions, writeMode, receipts, close, disconnected() {
      if (!lifetime.aborted) onHealth?.(false);
    }, call(id, name, args) {
      lifetime.throwIfAborted();
      return call(id, name, args);
    }, ready() {
      if (!ready) {
        onReady?.();
        onHealth?.(true);
      }
      ready = true;
    }, get connected() { return ready; }};
    if (native) {
      connection = await listenCore(tmp, core);
      if (lifetime.aborted) connection.close();
      lifetime.throwIfAborted();
      core.server = connection.server;
    }
    if (!native) onHealth?.(true);
    return core;
  } catch (error) {
    await close();
    throw error;
  }
}
