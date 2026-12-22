import {createConnection} from 'node:net';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {VELA_CORE_MAX_FRAME_BYTES} from '../src/bot-tools.ts';

const limitError = {code: -32602, message: '工具消息过长，请缩小范围', data: {code: 'limit'}};

export function sendFrame(socket, message) {
  let body = Buffer.from(JSON.stringify(message));
  if (body.length > VELA_CORE_MAX_FRAME_BYTES) body = Buffer.from(JSON.stringify({seq: message.seq, error: limitError}));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  socket.write(Buffer.concat([length, body]));
}

export async function* frames(socket, limit = VELA_CORE_MAX_FRAME_BYTES) {
  let pending = Buffer.alloc(0), skip = 0;
  for await (let chunk of socket) {
    if (skip) {
      const n = Math.min(skip, chunk.length);
      skip -= n;
      chunk = chunk.subarray(n);
    }
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = pending.readUInt32BE(0);
      if (!length || length > limit) {
        skip = Math.max(0, length + 4 - pending.length);
        pending = pending.subarray(length + 4);
        yield {error: limitError};
        continue;
      }
      if (pending.length < length + 4) break;
      yield JSON.parse(pending.toString('utf8', 4, length + 4));
      pending = pending.subarray(length + 4);
    }
  }
  if (pending.length || skip) throw new Error('连接不完整');
}

async function* requests() {
  process.stdin.setEncoding('utf8');
  let pending = '', oversized = false;
  for await (const chunk of process.stdin) {
    const lines = chunk.split('\n');
    for (const [index, part] of lines.entries()) {
      if (!oversized) {
        pending += part;
        oversized = Buffer.byteLength(pending) > VELA_CORE_MAX_FRAME_BYTES;
      }
      if (index === lines.length - 1) break;
      if (oversized) {
        const id = pending.match(/^[^{]*\{[^{}]*?"id"\s*:\s*("[^"\\]{0,256}"|-?\d+)/)?.[1];
        yield {jsonrpc: '2.0', id: id ? JSON.parse(id) : null, error: limitError};
      } else if (pending.trim()) yield JSON.parse(pending);
      pending = '';
      oversized = false;
    }
  }
}

async function serve() {
  const ticket = readFileSync(process.env.VELA_CORE_TICKET).toString('hex');
  const socket = createConnection(process.env.VELA_CORE_PIPE);
  await once(socket, 'connect');
  socket.on('close', () => process.stdin.destroy());
  const reader = frames(socket);
  let seq = 0;
  const forward = async request => {
    sendFrame(socket, {...request, seq: ++seq});
    const {value} = await reader.next();
    if (value?.seq !== seq && !value?.error) throw new Error('连接失效');
    return value;
  };
  try {
    if (!(await forward({ticket})).ok) return;
    let phase = 'new';
    for await (const req of requests()) {
      if (req.jsonrpc !== '2.0') break;
      const {id, method, params} = req;
      if (req.error === limitError) {
        process.stdout.write(JSON.stringify(req) + '\n');
        continue;
      }
      if (method === 'notifications/initialized' && phase === 'init') { phase = 'ready'; continue; }
      if (method === 'notifications/cancelled') break;
      if (typeof id !== 'string' && !Number.isSafeInteger(id)) continue;
      let response;
      if (method === 'initialize' && phase === 'new') {
        phase = 'init';
        const supported = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
        response = {result: {protocolVersion: supported.includes(params?.protocolVersion) ? params.protocolVersion : supported[0],
          capabilities: {tools: {}}, serverInfo: {name: 'vela-core', version: '1.0.0'}}};
      } else if (method === 'ping') response = {result: {}};
      else if (phase === 'ready' && ['tools/list', 'tools/call'].includes(method)) {
        const result = await forward({id, method, params});
        response = result.error ? {error: result.error} : {result: result.result};
      } else response = {error: {code: -32601, message: '方法不可用'}};
      const line = JSON.stringify({jsonrpc: '2.0', id, ...response});
      process.stdout.write((Buffer.byteLength(line) > VELA_CORE_MAX_FRAME_BYTES
        ? JSON.stringify({jsonrpc: '2.0', id: String(id).length <= 256 ? id : null, error: limitError}) : line) + '\n');
    }
  } finally { socket.destroy(); }
}

if (import.meta.main) serve().catch(() => { process.exitCode = 1; process.stdin.destroy(); });
