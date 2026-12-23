export type ThinkingMode = "off" | "low" | "medium" | "high" | "auto";

const nonReasoningModelRe = /^(?:gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-3\.5|chatgpt-4o|qwen2(?:\.\d+)?|qwen-(?:turbo|plus|max|long)(?:$|[-_])|deepseek-chat(?:$|[-_])|deepseek-v3(?:$|[-_](?![12]))|moonshot-v1|kimi-k1|glm-4-(?:air|flash|plus|long|0520)|gemini-1\.5|gemini-2\.0-flash(?!-thinking))/i;
const arkOrGlmThinkingModelRe = /^(?:doubao-seed|doubao-1[.-]5-thinking|ep-|glm-(?:4\.[5-9]|5|z1))/i;
const openaiReasoningEffortRe = /^(?:gpt-5|gpt-6|o1|o3|o4|gemini-2\.5|gemini-3|gemini-4)/i;
const minLowEffortRe = /^(?:o[134](?:[-._]|$)|gemini-2\.5-pro|gemini-4)/i;
const minMinimalEffortRe = /^(?:gpt-5(?:$|-(?:mini|nano|pro)(?:$|[-_]))|gemini-3)/i;
const enableThinkingModelRe = /^(?:qwen3|qwen4|qwq|deepseek-(?:r1|v3\.[12]|v4)|kimi-k[23]|hunyuan-t1|minimax-m[12])/i;

const thinkingErrorRe = /enable_thinking|reasoning_effort|thinking_config|\bthinking\b|\breasoning\b|extra_forbidden|unrecognized|unknown\s+(?:field|param|parameter|argument|property)|invalid\s+(?:param|parameter|argument|field)|unsupported\s+(?:param|parameter|value|option)|not\s+permitted/i;

function normalizeModelName(model: string): string {
  const trimmed = model.trim().toLowerCase();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Resolve provider-appropriate thinking control fields for OpenAI-compatible `/chat/completions` APIs.
 * Returns `null` when no thinking parameter should be sent (either `auto` or known non-reasoning models).
 */
export function resolveThinkingFields(
  baseUrl: string,
  model: string,
  mode: ThinkingMode = "off",
): Record<string, unknown> | null {
  if (mode === "auto") return null;
  const host = hostOf(baseUrl);
  const rawModel = model.trim().toLowerCase();
  const shortModel = normalizeModelName(model);
  if (!shortModel) return null;

  // OpenRouter uses a unified `reasoning` object across upstream models.
  if (host === "openrouter.ai" || host.endsWith(".openrouter.ai")) {
    if (nonReasoningModelRe.test(shortModel)) return null;
    return mode === "off" ? { reasoning: { enabled: false } } : { reasoning: { effort: mode } };
  }

  // Known non-reasoning models should never receive extra thinking keys.
  if (nonReasoningModelRe.test(shortModel)) return null;

  // Volcengine Ark (Doubao Seed) & Zhipu GLM-4.5+ / Z.AI use `thinking: { type: "disabled" | "enabled" }`.
  if (
    host.endsWith(".volces.com")
    || host.endsWith(".volcengine.com")
    || host.endsWith(".bigmodel.cn")
    || host === "api.z.ai"
    || host.endsWith(".z.ai")
    || arkOrGlmThinkingModelRe.test(shortModel)
  ) {
    return { thinking: { type: mode === "off" ? "disabled" : "enabled" } };
  }

  // OpenAI reasoning models (gpt-5/6, o1/o3/o4) & Google Gemini OpenAI-compatible endpoints use `reasoning_effort`.
  if (
    host === "api.openai.com"
    || host === "generativelanguage.googleapis.com"
    || openaiReasoningEffortRe.test(shortModel)
    || rawModel.startsWith("openai/")
    || rawModel.startsWith("google/gemini-2.5")
    || rawModel.startsWith("google/gemini-3")
    || rawModel.startsWith("google/gemini-4")
  ) {
    if (mode === "off") {
      // Per official OpenAI & Gemini OpenAI-compatible docs:
      // o1/o3/o4, gemini-2.5-pro, gemini-4 cannot disable thinking (min "low");
      // original gpt-5/5-mini/5-nano and gemini-3 use min "minimal"; gpt-5.1+ & gemini-2.5-flash support "none".
      const offEffort = minLowEffortRe.test(shortModel)
        ? "low"
        : minMinimalEffortRe.test(shortModel)
          ? "minimal"
          : "none";
      return { reasoning_effort: offEffort };
    }
    return { reasoning_effort: mode };
  }

  // DashScope / Qwen3 / QwQ / SiliconFlow / vLLM / SGLang / DeepSeek-R1 / Kimi-K2 / custom OpenAI-compatible gateways
  // default to `enable_thinking`, with automatic 400/422 strip-and-cache fallback in `postChatCompletion`.
  if (
    host.includes("dashscope")
    || host.includes("siliconflow")
    || enableThinkingModelRe.test(shortModel)
  ) {
    return { enable_thinking: mode !== "off" };
  }

  return { enable_thinking: mode !== "off" };
}

export function isThinkingParamError(status: number, body: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return thinkingErrorRe.test(body);
}

/**
 * Strip complete `<think>...</think>` reasoning blocks that some relays prepend into `message.content`.
 */
export function stripThinkTags(text: string): string {
  if (!text || !text.includes("<")) return text;
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  return cleaned || text;
}
