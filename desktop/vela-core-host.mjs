import {randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {join} from 'node:path';
import {VELA_BROWSER_TOOL_DEFINITIONS, VELA_CORE_TOOL_DEFINITIONS, isVelaBrowserToolName} from '../src/bot-tools.ts';
import {ProviderError, toolBudget} from './bot-tool-loop.mjs';
import {frames, sendFrame} from './vela-core-stdio.mjs';

async function listen(tmp, core) {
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
    if (!consumed) close();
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
    for await (const frame of frames(socket, 18000)) {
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
        } catch {
          sendFrame(socket, {seq, error: {code: -32602, message: '工具调用失败，请检查授权和参数'}});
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

async function dispatchBrowserTool(browser, name, args, {workDir, allowChatReply}) {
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
    return browser.sendChatViaBrowserAutomation(args);
  }
  throw new ProviderError('未知的浏览器工具');
}

export async function openCoreHost({
  session, origin, account, input, signal, update, tmp, native = true, lease, onReady,
  useCoreMcp = true, browser = null, allowBrowserTools = false, allowChatBrowserReply = false, workDir = null,
}) {
  const controller = new AbortController();
  const lifetime = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(180000)]);
  let grantToken = null;
  let post = null;
  const definitions = [];
  if (useCoreMcp) {
    const proof = account.serverProof();
    if (!proof || !input.botId) throw new ProviderError('请先绑定本机设备并保存 Bot 的中台授权');
    const headers = {'Content-Type': 'application/json', Origin: origin, ...proof};
    if (lease) {
      headers['X-Bot-Lease-Token'] = lease.leaseToken;
      headers['X-Bot-Generation'] = String(lease.generation);
    }
    post = async (action, body) => {
      const deadline = AbortSignal.timeout(8000);
      const requestSignal = action === 'close' ? deadline : AbortSignal.any([lifetime, deadline]);
      requestSignal.throwIfAborted();
      const res = await session.fetch(origin + '/api/bots/core/' + action, {method: 'POST', headers,
        credentials: 'include', redirect: 'error', cache: 'no-store', body: JSON.stringify(body), signal: requestSignal});
      if (!res.ok) throw new ProviderError('中台访问失败，请检查设备和 Bot 授权后重试');
      return res.status === 204 ? null : res.json();
    };
    const purpose = lease?.kind ?? 'chat';
    const chatId = lease || (typeof input.chatId === 'string' && input.chatId.startsWith('auto:')) ? undefined : input.chatId;
    const grant = await post('open', {botId: input.botId, purpose, chatId,
      runId: lease?.runId, expectedScopeVersion: input.expectedScopeVersion});
    grantToken = grant?.grantToken ?? null;
    if (!grantToken) throw new ProviderError('未能获取中台授权');
    const allowed = new Set(grant.tools ?? grant.allowedTools ?? []);
    definitions.push(...VELA_CORE_TOOL_DEFINITIONS.filter(x => allowed.has(x.name) && (!lease || x.access === 'read')));
  }
  if (allowBrowserTools && browser && !lease) {
    for (const def of VELA_BROWSER_TOOL_DEFINITIONS) {
      if (def.name === 'vela_browser_chat_reply' && !allowChatBrowserReply) continue;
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
    const call = toolBudget(definitions, async (tool, args) => {
      if (isVelaBrowserToolName(tool)) {
        const result = await dispatchBrowserTool(browser, tool, args, {workDir, allowChatReply: allowChatBrowserReply});
        lifetime.throwIfAborted();
        return {v: 1, trust: 'untrusted_external_content', data: result};
      }
      const response = await post('call', {grantToken, tool, args, opId: randomUUID()});
      lifetime.throwIfAborted();
      return response.result ?? response;
    }, update);
    let ready = !native;
    const core = {definitions, close, call(id, name, args) {
      lifetime.throwIfAborted();
      return call(id, name, args);
    }, ready() {
      if (!ready) onReady?.();
      ready = true;
    }, get connected() { return ready; }};
    if (native) {
      connection = await listen(tmp, core);
      if (lifetime.aborted) connection.close();
      lifetime.throwIfAborted();
      core.server = connection.server;
    }
    return core;
  } catch (error) {
    await close();
    throw error;
  }
}
