import * as http from "node:http";
import * as https from "node:https";
import { connect } from "node:tls";
import type { Duplex } from "node:stream";
import { ApiError } from "../api-error.ts";
import { apiKey } from "../gemini.ts";
import { deepseekConfig } from "../deepseek.ts";

const poolOptions = { keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 16 };
const httpAgent = new http.Agent(poolOptions);
const httpsAgent = new https.Agent(poolOptions);
const modelsWithoutThinkingConfig = new Set<string>();

type PostOptions = {
  headers: Record<string, string>;
  body: string;
  proxyUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
};
type Result = { status: number; body: string };
class Unavailable extends ApiError {
  constructor() { super(503, "聊天翻译服务暂时连不上，请稍后重试"); }
}
const invalidResponse = () => new ApiError(502, "翻译服务返回的内容不完整，请重试");

async function readBody(stream: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > 1024 * 1024) throw invalidResponse();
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
    const client = target.protocol === "https:"
      ? https.request(target, { ...request, agent: httpsAgent })
      : http.request(target, { ...request, agent: httpAgent });
    const response = await post(client, options.body);
    return { status: response.statusCode!, body: await readBody(response) };
  } catch (error) {
    if (options.signal?.aborted) throw new ApiError(409, "已取消请求");
    if (error instanceof ApiError) throw error;
    throw new Unavailable();
  }
}

function result<T>(response: Result, provider: "gemini" | "deepseek", startedAt: number) {
  if (response.status === 429 || response.status >= 500) throw new Unavailable();
  if (response.status < 200 || response.status >= 300) throw new ApiError(502, "翻译请求未成功，请联系管理员检查设置");
  try {
    const envelope = JSON.parse(response.body);
    const content = provider === "gemini"
      ? envelope.candidates[0].content.parts[0].text
      : envelope.choices[0].message.content;
    const data: T = JSON.parse(content);
    return { data, provider, latencyMs: Math.max(1, Math.round(performance.now() - startedAt)) };
  } catch {
    throw invalidResponse();
  }
}

type ChatAiRequest = {
  systemPrompt: string;
  userPayload: unknown;
  schema?: object;
  thinkingBudget?: number;
  signal?: AbortSignal;
};

export async function callChatAiJson<T>({ systemPrompt, userPayload, schema, thinkingBudget, signal }: ChatAiRequest) {
  const key = await apiKey();
  if (!key) throw new ApiError(503, "聊天翻译尚未设置好，请联系管理员");
  const model = process.env.QUOTE_CHAT_GEMINI_MODEL || "gemini-3.1-flash-lite";
  const base = (process.env.QUOTE_CHAT_GEMINI_BASE_URL || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
  const user = JSON.stringify(userPayload);
  const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const generate = (thinkingConfig?: { thinkingBudget: number }) => postJsonThroughProxy(url, {
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, temperature: 0, thinkingConfig },
    }),
    proxyUrl: process.env.QUOTE_AI_PROXY_URL, signal,
  });
  const startedAt = performance.now();
  try {
    const thinkingConfig = thinkingBudget !== undefined && !modelsWithoutThinkingConfig.has(model)
      ? { thinkingBudget } : undefined;
    let response = await generate(thinkingConfig);
    if (thinkingConfig && response.status === 400 && /thinkingConfig|thinkingBudget/i.test(response.body)) {
      modelsWithoutThinkingConfig.add(model);
      response = await generate();
    }
    return result<T>(response, "gemini", startedAt);
  } catch (error) {
    if (!(error instanceof Unavailable) || signal?.aborted || process.env.QUOTE_CHAT_DEEPSEEK_FALLBACK !== "1") throw error;
    const config = await deepseekConfig();
    if (!config.apiKey) throw error;
    const fallback = (process.env.QUOTE_CHAT_DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/+$/, "");
    const response = await postJsonThroughProxy(`${fallback}/chat/completions`, {
      headers: { "content-type": "application/json", authorization: "Bearer " + config.apiKey },
      body: JSON.stringify({
        model: config.model, response_format: { type: "json_object" },
        messages: [{ role: "system", content: systemPrompt }, { role: "user", content: user }],
      }),
      signal,
    });
    return result<T>(response, "deepseek", startedAt);
  }
}
