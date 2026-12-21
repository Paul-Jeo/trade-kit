import {createConnection} from 'node:net';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';

export function sendFrame(socket, message) {
  const body = Buffer.from(JSON.stringify(message));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  socket.write(Buffer.concat([length, body]));
}

export async function* frames(socket, limit) {
  let pending = Buffer.alloc(0);
  for await (const chunk of socket) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = pending.readUInt32BE(0);
      if (!length || length > limit) throw new Error('帧长度无效');
      if (pending.length < length + 4) break;
      yield JSON.parse(pending.toString('utf8', 4, length + 4));
      pending = pending.subarray(length + 4);
    }
  }
  if (pending.length) throw new Error('连接不完整');
}

async function* requests() {
  process.stdin.setEncoding('utf8');
  let pending = '';
  for await (const chunk of process.stdin) {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    if (Buffer.byteLength(pending) > 18000) throw new Error('消息过长');
    for (const line of lines) {
      if (Buffer.byteLength(line) > 18000) throw new Error('消息过长');
      if (line.trim()) yield JSON.parse(line);
    }
  }
}

async function serve() {
  const ticket = readFileSync(process.env.VELA_CORE_TICKET).toString('hex');
  const socket = createConnection(process.env.VELA_CORE_PIPE);
  await once(socket, 'connect');
  socket.on('close', () => process.stdin.destroy());
  const reader = frames(socket, 131072);
  let seq = 0;
  const forward = async request => {
    sendFrame(socket, {...request, seq: ++seq});
    const {value} = await reader.next();
    if (value?.seq !== seq) throw new Error('连接失效');
    return value;
  };
  try {
    if (!(await forward({ticket})).ok) return;
    let phase = 'new';
    for await (const req of requests()) {
      if (req.jsonrpc !== '2.0') break;
      const {id, method, params} = req;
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
      process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, ...response}) + '\n');
    }
  } finally { socket.destroy(); }
}

if (import.meta.main) serve().catch(() => { process.exitCode = 1; process.stdin.destroy(); });
