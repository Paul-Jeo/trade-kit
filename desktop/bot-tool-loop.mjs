import {createHash, randomUUID} from 'node:crypto';
import {
  VELA_CORE_MAX_API_ROUNDS, VELA_CORE_MAX_TURN_CALLS, VELA_CORE_MAX_TURN_BYTES,
  VELA_CORE_MAX_ARGS_BYTES, VELA_CORE_MAX_PROPOSE_BYTES, VELA_CORE_MAX_ENVELOPE_BYTES,
  VELA_CORE_MAX_WRITE_ARGS_BYTES, VELA_CORE_MAX_RESULT_BYTES,
} from '../src/bot-tools.ts';

export class ProviderError extends Error {
  constructor(message, details = {}) {
    super(message);
    Object.assign(this, details);
  }
}

export function taskOperationId(runId, tool, ordinal = 0) {
  const hex = createHash('sha256').update(JSON.stringify([runId, tool, ordinal])).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// Only the closed subset used by the bundled extraction and tool schemas.
export function conforms(value, schema, root = schema) {
  if (schema.$ref) return conforms(value, root.$defs[schema.$ref.split('/').at(-1)], root);
  if (schema.anyOf) return schema.anyOf.some(option => conforms(value, option, root));
  if (schema.enum && !schema.enum.includes(value)) return false;
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (![schema.type].flat().includes(type) && !(schema.type === 'integer' && Number.isSafeInteger(value))) return false;
  switch (type) {
    case 'object':
      return (schema.required ?? []).every(k => Object.hasOwn(value, k)) && Object.entries(value).every(([k, v]) =>
        Object.hasOwn(schema.properties, k) && conforms(v, schema.properties[k], root));
    case 'array':
      return !(value.length < schema.minItems || value.length > schema.maxItems) && value.every(v => conforms(v, schema.items, root));
    case 'string':
      return !value.includes('\0') && !(value.length < schema.minLength || value.length > schema.maxLength)
        && (!schema.pattern || new RegExp(schema.pattern).test(value));
    case 'number':
      return Number.isFinite(value) && !(value < schema.minimum || value > schema.maximum);
    default: return true;
  }
}

export function toolBudget(definitions, execute, update, runId) {
  let calls = 0, bytes = 0;
  const replay = new Map(), ordinals = new Map();
  return async (id, name, args) => {
    const definition = definitions.find(tool => tool.name === name);
    const serialized = JSON.stringify([name, args]);
    const limit = definition?.access === 'write' ? VELA_CORE_MAX_WRITE_ARGS_BYTES
      : definition?.access === 'propose' ? VELA_CORE_MAX_PROPOSE_BYTES : VELA_CORE_MAX_ARGS_BYTES;
    if (Buffer.byteLength(JSON.stringify(args) ?? '') > limit) throw new ProviderError('工具参数过长', {code: 'limit'});
    if (typeof id !== 'string' || !id || id.length > 256 || !definition
      || !conforms(args, definition.inputSchema)) throw new ProviderError('工具未授权或参数无效');
    let entry = replay.get(id);
    if (entry && entry.serialized !== serialized) throw new ProviderError('工具调用编号重复且参数不同');
    if (++calls > VELA_CORE_MAX_TURN_CALLS || bytes >= VELA_CORE_MAX_TURN_BYTES) {
      throw new ProviderError('本轮工具调用已达上限', {code: 'limit'});
    }
    if (!entry) {
      const ordinal = ordinals.get(name) ?? 0;
      ordinals.set(name, ordinal + 1);
      entry = {serialized, opId: runId ? taskOperationId(runId, name, ordinal) : randomUUID()};
      replay.set(id, entry);
    }
    const status = status => update?.({toolCall: {name, label: definition.label, status}});
    status('running');
    try {
      entry.pending ??= Promise.resolve().then(() => execute(name, args, entry.opId)).catch(error => {
        entry.pending = null;
        throw error;
      });
      const value = await entry.pending;
      const result = JSON.stringify(value);
      const size = Buffer.byteLength(result);
      bytes += size;
      const data = value?.result ?? value;
      if (Buffer.byteLength(JSON.stringify(data?.data ?? data)) > VELA_CORE_MAX_RESULT_BYTES
        || size > VELA_CORE_MAX_ENVELOPE_BYTES || bytes > VELA_CORE_MAX_TURN_BYTES) {
        throw new ProviderError('工具返回过长，请缩小查询范围', {code: 'limit'});
      }
      status('done');
      return result;
    } catch (error) {
      status('error');
      throw error;
    }
  };
}

export async function runToolLoop({body, claude, core, request, signal}) {
  const tools = core.definitions.map(({name, description, inputSchema}) => claude
    ? {name, description, input_schema: inputSchema}
    : {type: 'function', function: {name, description, parameters: inputSchema}});
  const messages = [...body.messages];
  const payload = {...body, messages, tools, stream: false};
  delete payload.stream_options;
  const usage = {};
  for (let round = 0; round < VELA_CORE_MAX_API_ROUNDS; round++) {
    signal.throwIfAborted();
    const response = await request(payload, round);
    if (!response && !round) return null;
    const message = claude ? response : response.choices?.[0]?.message;
    if (!message) throw new ProviderError('提供商工具回复格式异常');
    for (const [k, v] of Object.entries(response.usage ?? {})) {
      if (Number.isSafeInteger(v)) usage[k] = (usage[k] ?? 0) + v;
    }
    const calls = claude ? message.content.filter(part => part.type === 'tool_use') : message.tool_calls;
    if (!calls?.length) {
      const text = claude ? message.content.filter(x => x.type === 'text').map(x => x.text).join('') : message.content;
      if (typeof text !== 'string' || !text.trim()) throw new ProviderError('提供商未返回完整回复，请重试');
      return {text, usage};
    }
    if (round + 1 === VELA_CORE_MAX_API_ROUNDS) break;
    messages.push(claude ? {role: 'assistant', content: message.content} : {...message, role: 'assistant'});
    const results = [];
    for (const call of calls) {
      signal.throwIfAborted();
      let args;
      try { args = claude ? call.input : JSON.parse(call.function.arguments); }
      catch { throw new ProviderError('工具参数格式异常'); }
      const content = await core.call(call.id, claude ? call.name : call.function.name, args);
      if (claude) results.push({type: 'tool_result', tool_use_id: call.id, content});
      else messages.push({role: 'tool', tool_call_id: call.id, content});
    }
    if (claude) messages.push({role: 'user', content: results});
  }
  throw new ProviderError('本轮工具对话已达上限，请缩小查询范围', {code: 'limit'});
}
