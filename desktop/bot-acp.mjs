import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {botDirectory} from './boundaries.mjs';
import {listenCore} from './vela-core-host.mjs';
import {ProviderError} from './bot-tool-loop.mjs';

const cleanup = path => rm(path, {recursive: true, force: true, maxRetries: 4}).catch(() => {});
const unavailable = () => new ProviderError('Antigravity 进程已退出，请重试');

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
      if (init.protocolVersion === 1) return client;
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
    this.child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n');
  }

  request(method, params, signal) {
    signal.throwIfAborted();
    if (this.closed) throw unavailable();
    const id = ++this.seq;
    const abort = () => {
      if (method === 'session/prompt') this.send({method: 'session/cancel', params: {sessionId: params.sessionId}});
      else if (method !== 'session/close') this.dispose();
      this.pending.get(id)?.reject(signal.reason);
    };
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
      signal.addEventListener('abort', abort, {once: true});
      this.send({method, params, id});
    }).finally(() => {
      signal.removeEventListener('abort', abort);
      this.pending.delete(id);
    });
  }

  receive({id, method, params, result, error}) {
    if (method === 'session/update') {
      this.sessions.get(params.sessionId)?.update?.(params.update);
    } else if (method && id != null) {
      this.send({id, error: {code: -32601, message: 'Unsupported client method'}});
    } else if (error) {
      this.pending.get(id)?.reject(new Error(error.message));
    } else {
      this.pending.get(id)?.resolve(result);
    }
  }

  async close(session) {
    this.sessions.delete(session.id);
    session.bridge?.close();
    if (session.id && !this.closed) {
      await this.request('session/close', {sessionId: session.id}, AbortSignal.timeout(2000)).catch(() => {});
    }
    await cleanup(session.cwd);
  }

  async create({key, model, workspace, prepare, servers, core, signal}) {
    const session = {key, cwd: botDirectory(this.root, 'session-' + randomUUID()), core};
    try {
      const {index} = prepare(session.cwd);
      session.index = index;
      if (core) {
        // The shim lives with the ACP session. Each turn owns a fresh grant and tool budget.
        session.bridge = await listenCore(session.cwd, {
          definitions: core.definitions,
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
    let text = '', keep = false;
    session.core = core;
    if (session.ready) core?.ready();
    session.update = event => {
      if (event.sessionUpdate === 'agent_message_chunk' && event.content?.type === 'text') {
        text += event.content.text;
        if (text.length > 4 * 1024 * 1024) throw unavailable();
        update({text});
      }
      if (event.sessionUpdate === 'tool_call' || event.sessionUpdate === 'tool_call_update') {
        const name = event.title || event.toolCallId;
        update({toolCall: {name, label: name, status: event.status === 'completed' ? 'done' : event.status === 'failed' ? 'error' : 'running'}});
      }
    };
    try {
      const result = await this.request('session/prompt', {sessionId: session.id,
        prompt: [{type: 'text', text: prompt(reuse, session.index)}]}, signal);
      signal.throwIfAborted();
      if (result.stopReason !== 'end_turn' || !text.trim()) throw new ProviderError('Antigravity 未返回完整回复，请重试');
      if (core && !session.ready) throw new ProviderError('Antigravity 未连接中台工具，请检查 CLI 版本');
      keep = Boolean(key);
      return {sessionId: session.id, text, usage: result.usage};
    } catch (error) {
      if (reuse && !text && !core?.receipts.length && !signal.aborted &&
        /session.*(?:invalid|expired|unknown|not found|closed)|(?:invalid|unknown).*session/i.test(error.message)) {
        return this.run({...options, previous: null});
      }
      throw error;
    } finally {
      session.update = session.core = null;
      if (!keep) await this.close(session);
    }
  }
}
