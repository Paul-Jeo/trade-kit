import * as http from "node:http";
import * as https from "node:https";
import { connect } from "node:tls";
import type { Duplex } from "node:stream";
import { ApiError } from "../api-error.ts";
import { readUnifiedTranslationConfig } from "../translation-config.ts";
import { ConcurrencyGate } from "../http/budget.ts";
import { isThinkingParamError, resolveThinkingFields, stripThinkTags, type ThinkingMode } from "./thinking-adapter.ts";

const poolOptions = { keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 16 };
const httpAgent = new http.Agent(poolOptions);
const httpsAgent = new https.Agent(poolOptions);
const modelsWithoutThinkingControl = new Set<string>();
const socketErrors = new Set(["ECONNRESET", "EPIPE", "ERR_SOCKET_CLOSED", "UND_ERR_SOCKET"]);

type PostOptions = {
  headers: Record<string, string>;
  body: string;
  proxyUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  attempt?: () => void | Promise<void>;
};
type Result = { status: number; body: string };
class Unavailable extends ApiError {
  constructor() { super(503, "聊天翻译服务暂时连不上，请稍后重试"); }
}
class InvalidResponse extends ApiError {
  constructor(message = "翻译服务返回的内容不完整，请重试") { super(502, message); }
}

export async function chatOpenAIConfig() {
  const cfg = await readUnifiedTranslationConfig();
  if (!cfg) return null;
  endpoint(cfg.baseUrl);
  return {
    key: cfg.apiKey,
    base: cfg.baseUrl,
    model: cfg.model,
    suggestModel: cfg.suggestModel,
    proxyUrl: cfg.proxyUrl,
  };
}
type OpenAIConfig = NonNullable<Awaited<ReturnType<typeof chatOpenAIConfig>>>;

async function readBody(stream: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > 1024 * 1024) throw new InvalidResponse();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function endpoint(url: string) {
  const parsed = URL.parse(url);
  if (!parsed || !["https:", "http:"].includes(parsed.protocol)) {
    throw new ApiError(503, "聊天翻译服务地址设置有误，请联系管理员");
  }
  return parsed;
}

function post(request: http.ClientRequest, body: string) {
  return new Promise<http.IncomingMessage>((resolve, reject) => {
    request.once("error", reject).once("response", resolve).end(body);
  });
}

async function viaProxy(target: URL, proxy: URL, { body, headers }: PostOptions, signal: AbortSignal): Promise<Result> {
  const proxyRequest = proxy.protocol === "https:" ? https.request : http.request;
  const address = { hostname: proxy.hostname.replace(/^\[|\]$/g, ""), port: proxy.port, agent: false, signal };
  const auth: Record<string, string> = {};
  if (proxy.username || proxy.password) {
    const credentials = decodeURIComponent(proxy.username) + ":" + decodeURIComponent(proxy.password);
    auth["Proxy-Authorization"] = "Basic " + Buffer.from(credentials).toString("base64");
  }
  if (target.protocol === "http:") {
    const response = await post(proxyRequest({ ...address, method: "POST", path: target.href,
      headers: { ...headers, ...auth, host: target.host } }), body);
    return { status: response.statusCode!, body: await readBody(response) };
  }
  const authority = target.hostname + ":" + (target.port || "443");
  const socket = await new Promise<Duplex>((resolve, reject) => {
    const req = proxyRequest({ ...address, method: "CONNECT", path: authority, headers: { ...auth, host: authority } });
    req.once("error", reject).once("connect", (res, tunnel, head) => {
      if (res.statusCode !== 200 || head.length) {
        tunnel.destroy();
        reject(res.statusCode === 429 || res.statusCode! >= 500 ? new Unavailable() :
          new ApiError(502, "代理连接失败，请检查代理设置"));
      } else resolve(tunnel);
    }).end();
  });
  try {
    const hostname = target.hostname.replace(/^\[|\]$/g, "");
    const originHeaders = Object.fromEntries(Object.entries(headers)
      .filter(([name]) => name.toLowerCase() !== "proxy-authorization"));
    const response = await post(https.request({
      hostname, port: target.port || 443, defaultPort: 443, method: "POST", path: target.pathname + target.search,
      headers: { ...originHeaders, host: target.host }, signal,
      createConnection: () => connect({ socket, servername: hostname }),
    }), body);
    return { status: response.statusCode!, body: await readBody(response) };
  } finally {
    socket.destroy();
  }
}

export async function postJsonThroughProxy(url: string, options: PostOptions): Promise<Result> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 25_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    signal.throwIfAborted();
    await options.attempt?.();
    signal.throwIfAborted();
    const target = endpoint(url);
    const loopback = /^(?:localhost\.?|127\.\d+\.\d+\.\d+|\[::1\])$/.test(target.hostname);
    const headers = Object.fromEntries(Object.entries(options.headers)
      .filter(([name]) => name.toLowerCase() !== "x-relay-token"));
    if (options.proxyUrl?.trim() && !loopback) {
      return await viaProxy(target, endpoint(options.proxyUrl), { ...options, headers }, signal);
    }
    const relayToken = process.env.QUOTE_CHAT_AI_RELAY_TOKEN?.trim();
    if (loopback && relayToken) headers["x-relay-token"] = relayToken;
    const request = { method: "POST", headers, signal };
    const send = (fresh: boolean) => post(target.protocol === "https:"
      ? https.request(target, { ...request, agent: fresh ? false : httpsAgent })
      : http.request(target, { ...request, agent: fresh ? false : httpAgent }), options.body);
    const response = await send(false).catch(async error => {
      if (signal.aborted || !(socketErrors.has(error.code) || /socket hang up/i.test(error.message))) throw error;
      await options.attempt?.();
      return send(true);
    });
    return { status: response.statusCode!, body: await readBody(response) };
  } catch (error) {
    if (options.signal?.aborted) throw new ApiError(409, "已取消请求");
    if (error instanceof ApiError) throw error;
    throw new Unavailable();
  }
}

type ChatAiRequest<T> = {
  userId?: string;
  singleAttempt?: boolean;
  systemPrompt: string;
  userPayload: unknown;
  schema?: object;
  thinkingBudget?: number;
  signal?: AbortSignal;
  decode?: (value: T) => T;
  translation?: {
    config: OpenAIConfig | null;
    plain?: { prompt: string; fromText: (text: string) => T };
  };
};

type Provider = "qwen" | "openai";

function result<T>(response: Result, provider: Provider, startedAt: number,
  decode?: (value: T) => T, fromText?: (text: string) => T) {
  if (response.status === 429 || response.status >= 500) throw new Unavailable();
  if (response.status < 200 || response.status >= 300) throw new ApiError(502, "翻译请求未成功，请检查「设置 → AI 提供商账号」里的翻译 API 配置");
  try {
    const envelope = JSON.parse(response.body);
    const choice = envelope.choices[0];
    const finish = choice.finish_reason;
    if (finish !== undefined && finish !== "stop") throw new InvalidResponse();
    const content = choice.message.content;
    if (typeof content !== "string") throw new InvalidResponse();
    const cleaned = stripThinkTags(content);
    const raw: T = fromText ? fromText(cleaned) : JSON.parse(cleaned);
    const data = decode ? decode(raw) : raw;
    const prompt = envelope.usage?.prompt_tokens;
    const cached = envelope.usage?.prompt_tokens_details?.cached_tokens;
    const usage: { promptTokens?: number; cachedTokens?: number } = {};
    if (Number.isSafeInteger(prompt) && prompt >= 0) usage.promptTokens = prompt;
    if (Number.isSafeInteger(cached) && cached >= 0) usage.cachedTokens = cached;
    return { data, provider, latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
      ...(Object.keys(usage).length ? { usage } : {}) };
  } catch (error) {
    throw new InvalidResponse(error instanceof ApiError ? error.message : undefined);
  }
}

export async function postChatCompletion(config: {baseUrl: string; apiKey: string; model: string; proxyUrl?: string},
  body: object, options: Pick<PostOptions, "signal" | "timeoutMs" | "attempt"> & { thinking?: ThinkingMode } = {}) {
  const { thinking = "off", ...postOptions } = options;
  const thinkingFields = resolveThinkingFields(config.baseUrl, config.model, thinking);
  const id = JSON.stringify([config.baseUrl, config.model, thinking]);
  const send = (extra?: Record<string, unknown> | null) => postJsonThroughProxy(config.baseUrl + "/chat/completions", {
    headers: { "content-type": "application/json", authorization: "Bearer " + config.apiKey },
    body: JSON.stringify({ model: config.model, ...body, ...(extra ?? {}) }),
    proxyUrl: config.proxyUrl, ...postOptions,
  });
  if (!thinkingFields || modelsWithoutThinkingControl.has(id)) return send();
  const response = await send(thinkingFields);
  if (!isThinkingParamError(response.status, response.body)) return response;
  modelsWithoutThinkingControl.add(id);
  return send();
}

const upstream = new ConcurrencyGate(8, 16, 2000);
const userSlots = new Map<string, { gate: ConcurrencyGate; users: number }>();

export async function callChatAiJson<T>(request: ChatAiRequest<T>) {
  const user = request.userId ?? "background";
  const slots = userSlots.get(user) ?? { gate: new ConcurrencyGate(3, 4, 1500), users: 0 };
  const timeout = AbortSignal.timeout(27_000);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  slots.users++;
  userSlots.set(user, slots);
  try {
    return await slots.gate.run(() => upstream.run(() => generateReply(request, signal), signal), signal);
  } catch (error) {
    if (request.signal?.aborted) throw new ApiError(409, "已取消请求");
    if (timeout.aborted) throw new Unavailable();
    throw error;
  } finally {
    if (!--slots.users) userSlots.delete(user);
  }
}

async function generateReply<T>({ systemPrompt, userPayload,
  translation, decode, singleAttempt }: ChatAiRequest<T>, signal: AbortSignal) {
  let attempts = 0;
  const attempt = () => {
    if (++attempts > (singleAttempt ? 1 : 4)) throw new Unavailable();
  };
  const config = translation ? translation.config : await chatOpenAIConfig();
  signal.throwIfAborted();
  if (!config) {
    throw new ApiError(503, "翻译 API 尚未配置，请先在「设置 → AI 提供商账号」填写 API Key");
  }
  const startedAt = performance.now();
  const user = JSON.stringify(userPayload);
  const plain = translation?.plain;
  const model = translation ? config.model : config.suggestModel;
  const response = await postChatCompletion({baseUrl: config.base, apiKey: config.key, model, proxyUrl: config.proxyUrl}, {
    messages: [{ role: "system", content: plain?.prompt ?? systemPrompt }, { role: "user", content: user }],
    response_format: plain ? undefined : { type: "json_object" },
  }, {signal, attempt});
  return result(response, /^qwen/i.test(model) ? "qwen" : "openai", startedAt, decode, plain?.fromText);
}
