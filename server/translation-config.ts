import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { ApiError } from "./api-error.ts";

export const DEFAULT_TRANSLATION_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const DEFAULT_TRANSLATION_MODEL = "qwen3.7-flash";

export type UnifiedTranslationConfig = {
  apiKey: string;
  baseUrl: string;
  model: string;
  suggestModel: string;
  proxyUrl?: string;
};

export type TranslationConfigStatus = {
  configured: boolean;
  baseUrl: string;
  model: string;
};

type StoredConfig = {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  suggestModel?: string;
};

export function translationConfigPath(): string {
  const env = process.env;
  if (env.QUOTE_TRANSLATION_API_CONFIG?.trim()) return resolve(env.QUOTE_TRANSLATION_API_CONFIG.trim());
  if (env.QUOTE_CHAT_OPENAI_CONFIG?.trim()) return resolve(dirname(env.QUOTE_CHAT_OPENAI_CONFIG.trim()), "translation-api-config.json");
  return resolve("server/private/translation-api-config.json");
}

function legacyOpenAiConfigPath(): string | null {
  const env = process.env;
  if (env.QUOTE_CHAT_OPENAI_CONFIG?.trim()) return resolve(env.QUOTE_CHAT_OPENAI_CONFIG.trim());
  return null;
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  const parsed = URL.parse(trimmed);
  if (!parsed || !["https:", "http:"].includes(parsed.protocol)) {
    throw new ApiError(400, "接口地址无效，请填写 http:// 或 https:// 开头的完整地址。");
  }
  if (process.env.QUOTE_OPEN_ACCESS === "0" && process.env.VELA_STANDALONE !== "1"
    && ["169.254.169.254", "[::ffff:a9fe:a9fe]"].includes(parsed.hostname)) {
    throw new ApiError(400, "翻译接口不能使用云服务器元数据地址。");
  }
  return trimmed;
}

async function readJsonFile(path: string): Promise<StoredConfig | null> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ApiError(503, "翻译 API 配置格式异常，请联系管理员重新保存。");
    }
    const record = raw as Record<string, unknown>;
    for (const key of ["apiKey", "baseUrl", "model", "suggestModel"]) {
      if (key in record && typeof record[key] !== "string") {
        throw new ApiError(503, "翻译 API 配置格式异常，请联系管理员重新保存。");
      }
    }
    return record as StoredConfig;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw new ApiError(503, "翻译 API 配置暂时无法读取，请联系管理员。");
  }
}

async function configValues() {
  const env = process.env;
  const primary = await readJsonFile(translationConfigPath());
  const legacy = primary === null ? legacyOpenAiConfigPath() : null;
  const file = primary ?? (legacy && legacy !== translationConfigPath() ? await readJsonFile(legacy) : null) ?? {};
  const apiKey = (primary ? file.apiKey : env.QUOTE_TRANSLATION_API_KEY ?? env.QUOTE_CHAT_OPENAI_API_KEY ?? file.apiKey)?.trim() ?? "";
  const baseUrl = (primary ? file.baseUrl : env.QUOTE_TRANSLATION_BASE_URL ?? env.QUOTE_CHAT_OPENAI_BASE_URL ?? file.baseUrl)?.trim() || DEFAULT_TRANSLATION_BASE_URL;
  const model = (primary ? file.model : env.QUOTE_TRANSLATION_MODEL ?? env.QUOTE_CHAT_OPENAI_MODEL ?? file.model)?.trim() || DEFAULT_TRANSLATION_MODEL;
  return {apiKey, baseUrl, model, suggestModel: file.suggestModel};
}

export async function readUnifiedTranslationConfig(): Promise<UnifiedTranslationConfig | null> {
  const {apiKey, baseUrl, model, suggestModel} = await configValues();
  if (!apiKey) return null;
  return {apiKey, baseUrl: normalizeUrl(baseUrl), model,
    suggestModel: (process.env.QUOTE_CHAT_SUGGEST_MODEL ?? suggestModel)?.trim() || model,
    proxyUrl: process.env.QUOTE_CHAT_OPENAI_PROXY_URL};
}

export async function translationConfigStatus(): Promise<TranslationConfigStatus> {
  const {apiKey, baseUrl, model} = await configValues();
  return {configured: Boolean(apiKey), baseUrl, model};
}

export async function saveUnifiedTranslationConfig(body: unknown): Promise<TranslationConfigStatus> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "请检查接口地址、API Key 和模型名称后再保存。");
  }
  const data = body as Record<string, unknown>;
  const allowedKeys = ["apiKey", "baseUrl", "model", "suggestModel", "clearKey"];
  if (Object.keys(data).some(k => !allowedKeys.includes(k))) {
    throw new ApiError(400, "请检查翻译 API 参数后再保存。");
  }
  if (data.apiKey !== undefined && (typeof data.apiKey !== "string" || data.apiKey.length > 4096 || /[\r\n]/.test(data.apiKey))) {
    throw new ApiError(400, "API Key 格式无效，请检查后重试。");
  }
  if (data.baseUrl !== undefined && (typeof data.baseUrl !== "string" || data.baseUrl.length > 2048 || /[\r\n]/.test(data.baseUrl))) {
    throw new ApiError(400, "接口地址格式无效，请检查后重试。");
  }
  for (const model of [data.model, data.suggestModel]) {
    if (model !== undefined && (typeof model !== "string" || !/^[a-zA-Z0-9._:/-]{1,120}$/.test(model.trim())))
      throw new ApiError(400, "模型名称格式无效，请检查后重试。");
  }
  if (data.clearKey !== undefined && typeof data.clearKey !== "boolean") {
    throw new ApiError(400, "参数无效。");
  }

  const current = await configValues();
  const nextBaseUrl = normalizeUrl(typeof data.baseUrl === "string" && data.baseUrl.trim() ? data.baseUrl : current.baseUrl);
  const nextModel = typeof data.model === "string" ? data.model.trim() : current.model;
  const nextKey = data.clearKey === true ? ""
    : typeof data.apiKey === "string" && data.apiKey.trim() ? data.apiKey.trim() : current.apiKey;
  const suggestModel = typeof data.suggestModel === "string" ? data.suggestModel.trim() : current.suggestModel;
  const path = translationConfigPath();
  const temp = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    const contents = JSON.stringify({ apiKey: nextKey, baseUrl: nextBaseUrl, model: nextModel, suggestModel }) + "\n";
    await writeFile(temp, contents, { mode: 0o600, flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
  return { configured: Boolean(nextKey), baseUrl: nextBaseUrl, model: nextModel };
}

export async function testUnifiedTranslationConfig(body?: unknown): Promise<{ ok: true; model: string; latencyMs: number }> {
  const input = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const saved = await configValues();
  const apiKey = typeof input.apiKey === "string" && input.apiKey.trim() ? input.apiKey.trim() : saved.apiKey;
  if (!apiKey) throw new ApiError(400, "请先填写 API Key 再测试连接。");
  const baseUrl = normalizeUrl(typeof input.baseUrl === "string" && input.baseUrl.trim() ? input.baseUrl : saved.baseUrl);
  const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : saved.model;

  const { postChatCompletion } = await import("./chat/ai-http.ts");
  const startedAt = performance.now();
  let response;
  try {
    response = await postChatCompletion({apiKey, baseUrl, model, proxyUrl: process.env.QUOTE_CHAT_OPENAI_PROXY_URL}, {
      max_tokens: 32, temperature: 0,
      messages: [{ role: "user", content: "Reply with OK" }],
    }, {signal: AbortSignal.timeout(20_000)});
  } catch {
    throw new ApiError(503, "无法连接到翻译接口，请检查接口地址或网络状态。");
  }
  if (response.status < 200 || response.status >= 300) {
    const code = response.status;
    if (code === 401 || code === 403) throw new ApiError(400, "API Key 无效或没有权限，请检查后重试。");
    if (code === 404) throw new ApiError(400, "接口地址或模型名称不存在，请检查后重试。");
    throw new ApiError(502, `翻译接口返回异常状态（HTTP ${code}），请检查配置后重试。`);
  }
  let data;
  try { data = JSON.parse(response.body); }
  catch { throw new ApiError(502, "翻译接口返回格式不符合 OpenAI 兼容规范。"); }
  if (!data?.choices?.[0]?.message || typeof data.choices[0].message.content !== "string") {
    throw new ApiError(502, "翻译接口返回格式不符合 OpenAI 兼容规范。");
  }
  return { ok: true, model, latencyMs: Math.max(1, Math.round(performance.now() - startedAt)) };
}
