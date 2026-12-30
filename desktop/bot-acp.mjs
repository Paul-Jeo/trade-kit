import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {acpPrompt, isMissingSession} from './bot-cli.mjs';
import {botDirectory} from './boundaries.mjs';
import {listenCore} from './vela-core-host.mjs';
import {ProviderError} from './bot-tool-loop.mjs';

const cleanup = path => rm(path, {recursive: true, force: true, maxRetries: 4}).catch(() => {});
const unavailable = () => new ProviderError('Antigravity 进程已退出，请重试');

export {isMissingSession};

export function interruptedTurn(cause) {
  const reason = cause.message.match(/(?:session|thread|conversation|rollout) (?:expired|closed|not found|unknown|missing)/i);
  return new ProviderError(`本轮执行中断${reason ? '（' + reason[0] + '）' : ''}，请先核对已执行的操作，避免重复提交`, {
    cause, retryable: false,
  });
}

export class AcpClient {
  static async start(tree, cli, root, env, signal) {
    const args = [...cli.args, 'acp', '--dangerously-skip-permissions', '--include-default-customizations=false',
      '--gemini-dir', botDirectory(root, 'gemini'), '--app-data-dir', 'vela'];
    signal.throwIfAborted();
    const child = await tree.launch(cli.file, args, {cwd: root, env, stdio: 'pipe'}, cli.digest);
    if (!child) throw unavailable();
    const client = new AcpClient(tree, child, root);
    try {
      signal.throwIfAborted();
      const init = await client.request('initialize', {protocolVersion: 1, clientCapabilities: {}},
        AbortSignal.any([signal, AbortSignal.timeout(5000)]));
      if (init.protocolVersion === 1) {
        client.supportsImages = init.agentCapabilities?.promptCapabilities?.image === true;
        return client;
      }
    } catch {
      if (signal.aborted) {
        client.dispose();
        signal.throwIfAborted();
      }
    }
    client.dispose();
    return null;
  }

  constructor(tree, child, root) {
    this.root = root;
    this.child = child;
    this.tree = tree;
    this.sessions = new Map();
    this.pending = new Map();
    this.seq = 0;
    this.stop = () => this.dispose();
    process.once('exit', this.stop);
    for (const stream of [child, child.stdin, child.stdout, child.stderr]) stream.on('error', this.stop);
    child.once('exit', this.stop);
    child.once('close', () => {
      this.dispose();
      void cleanup(root);
    });
    child.stderr.resume();
    let buffer = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      if (buffer.length > 4 * 1024 * 1024) return this.dispose();
      for (const line of lines) {
        if (!line.trim()) continue;
        try { this.receive(JSON.parse(line)); } catch { this.dispose(); }
      }
    });
  }

  dispose() {
    if (this.closed) return;
    this.closed = true;
    process.removeListener('exit', this.stop);
    for (const pending of this.pending.values()) pending.reject(unavailable());
    this.pending.clear();
    for (const session of this.sessions.values()) session.bridge?.close();
    this.sessions.clear();
    this.tree.kill(this.child);
  }

  send(message) {
    if (this.closed || this.child.stdin.destroyed || this.child.stdin.writableEnded) return;
    try {
      this.child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n');
    } catch {
      this.dispose();
    }
  }

  request(method, params, signal) {
    signal.throwIfAborted();
    if (this.closed) throw unavailable();
    const id = ++this.seq;
    const abort = () => {
      if (method === 'session/prompt') this.send({method: 'session/cancel', params: {sessionId: params.sessionId}});
      this.pending.get(id)?.reject(signal.reason);
      // A late session/new reply is the only way to learn which session to close.
      if (method !== 'session/new') this.pending.delete(id);
    };
    return new Promise((resolve, reject) => {
      this.pending.set(id, {reject, resolve: result => {
        if (method === 'session/new' && signal.aborted && result?.sessionId) {
          void this.closeRemote(result.sessionId);
        } else resolve(result);
      }});
      signal.addEventListener('abort', abort, {once: true});
      this.send({method, params, id});
    }).finally(() => {
      signal.removeEventListener('abort', abort);
    });
  }

  receive({id, method, params, result, error}) {
    if (method === 'session/update') {
      this.sessions.get(params.sessionId)?.update?.(params.update);
    } else if (method && id != null) {
      this.send({id, error: {code: -32601, message: 'Unsupported client method'}});
    } else {
      const pending = this.pending.get(id);
      this.pending.delete(id);
      if (error) pending?.reject(new Error(error.message));
      else pending?.resolve(result);
    }
  }

  async closeRemote(sessionId) {
    if (sessionId && !this.closed) {
      await this.request('session/close', {sessionId}, AbortSignal.timeout(2000)).catch(() => {});
    }
  }

  async close(session) {
    this.sessions.delete(session.id);
    session.bridge?.close();
    await this.closeRemote(session.id);
    await cleanup(session.cwd);
  }

  async create({key, model, workspace, prepare, servers, core, signal}) {
    const dir = botDirectory(this.root, 'session-' + randomUUID());
    const cwd = process.platform === 'darwin' ? realpathSync.native(dir) : dir;
    const session = {key, cwd, core};
    try {
      const {index} = prepare(session.cwd);
      session.index = index;
      if (core) {
        // The shim lives with the ACP session. Each turn owns a fresh grant and tool budget.
        session.bridge = await listenCore(session.cwd, {
          definitions: core.definitions,
          disconnected() { session.core?.disconnected(); },
          ready() { session.ready = true; session.core?.ready(); },
          call(...args) {
            if (!session.core) throw new ProviderError('本轮中台授权已结束');
            return session.core.call(...args);
          },
        });
      }
      const created = await this.request('session/new', {cwd: session.cwd, mcpServers: servers(session.bridge?.server),
        ...(workspace && {additionalDirectories: [workspace]})}, signal);
      if (!created.sessionId) throw unavailable();
      session.id = created.sessionId;
      signal.throwIfAborted();
      this.sessions.set(session.id, session);
      if (created.models?.currentModelId !== model) {
        await this.request('session/set_model', {sessionId: session.id, modelId: model}, signal);
      }
      return session;
    } catch (error) {
      await this.close(session);
      throw error;
    }
  }

  async run(options) {
    const {key, previous, core, signal, prompt, update} = options;
    const saved = this.sessions.get(previous);
    const reuse = Boolean(key && saved?.key === key);
    if (saved && !reuse) await this.close(saved);
    const session = reuse ? saved : await this.create(options);
    let text = '', keep = false, toolActivityObserved = false;
    session.core = core;
    if (session.ready) core?.ready();
    session.update = event => {
      if (event.sessionUpdate === 'agent_message_chunk' && event.content?.type === 'text') {
        text += event.content.text;
        if (text.length > 4 * 1024 * 1024) throw unavailable();
        update({text});
      }
      if (event.sessionUpdate?.startsWith('tool_')) {
        toolActivityObserved = true;
        const name = event.title || event.toolCallId;
        update({toolCall: {name, label: name, status: event.status === 'completed' ? 'done' : event.status === 'failed' ? 'error' : 'running'}});
      }
    };
    try {
      const result = await this.request('session/prompt', {sessionId: session.id,
        prompt: acpPrompt(signal, prompt(reuse, session.index), this.supportsImages)}, signal);
      signal.throwIfAborted();
      if (result.stopReason !== 'end_turn' || !text.trim()) throw new ProviderError('Antigravity 未返回完整回复，请重试');
      if (core && !session.ready) throw new ProviderError('Antigravity 未连接中台工具，请检查 CLI 版本');
      keep = Boolean(key);
      return {sessionId: session.id, text, usage: result.usage};
    } catch (error) {
      if (signal.aborted) throw error;
      const stale = reuse && isMissingSession(error.message);
      if (toolActivityObserved || core?.receipts.length || (stale && text)) throw interruptedTurn(error);
      if (stale) return this.run({...options, previous: null});
      throw error;
    } finally {
      session.update = session.core = null;
      if (!keep) await this.close(session);
    }
  }
}
