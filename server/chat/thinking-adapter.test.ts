import assert from "node:assert/strict";
import { test } from "node:test";
import { isThinkingParamError, resolveThinkingFields, stripThinkTags } from "./thinking-adapter.ts";

test("resolveThinkingFields maps major OpenAI-compatible providers accurately", () => {
  // DashScope / Qwen3 & Qwen4 & DeepSeek-V4
  assert.deepEqual(
    resolveThinkingFields("https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen3.7-flash", "off"),
    { enable_thinking: false },
  );
  assert.deepEqual(
    resolveThinkingFields("https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen4-max", "off"),
    { enable_thinking: false },
  );
  assert.deepEqual(
    resolveThinkingFields("https://dashscope.aliyuncs.com/compatible-mode/v1", "deepseek-v4-flash", "off"),
    { enable_thinking: false },
  );
  assert.deepEqual(
    resolveThinkingFields("http://openai.invalid/v1", "qwen3.7-flash", "off"),
    { enable_thinking: false },
  );
  assert.deepEqual(
    resolveThinkingFields("https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen3.7-flash", "low"),
    { enable_thinking: true },
  );

  // Volcengine Ark / Doubao & Zhipu GLM-4.5+
  assert.deepEqual(
    resolveThinkingFields("https://ark.cn-beijing.volces.com/api/v3", "doubao-seed-1-6-flash", "off"),
    { thinking: { type: "disabled" } },
  );
  assert.deepEqual(
    resolveThinkingFields("https://open.bigmodel.cn/api/paas/v4", "glm-4.7-flash", "off"),
    { thinking: { type: "disabled" } },
  );
  assert.deepEqual(
    resolveThinkingFields("https://api.z.ai/api/paas/v4", "glm-4.5", "medium"),
    { thinking: { type: "enabled" } },
  );

  // OpenAI & Gemini OpenAI-compatible (verified against official docs)
  assert.deepEqual(
    resolveThinkingFields("https://api.openai.com/v1", "gpt-5-mini", "off"),
    { reasoning_effort: "minimal" },
  );
  assert.deepEqual(
    resolveThinkingFields("https://api.openai.com/v1", "gpt-5.2", "off"),
    { reasoning_effort: "none" },
  );
  assert.deepEqual(
    resolveThinkingFields("https://api.openai.com/v1", "o4-mini", "off"),
    { reasoning_effort: "low" },
  );
  assert.deepEqual(
    resolveThinkingFields("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.5-flash", "off"),
    { reasoning_effort: "none" },
  );
  assert.deepEqual(
    resolveThinkingFields("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.5-pro", "off"),
    { reasoning_effort: "low" },
  );
  assert.deepEqual(
    resolveThinkingFields("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-3-flash", "off"),
    { reasoning_effort: "minimal" },
  );
  assert.deepEqual(
    resolveThinkingFields("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.5-pro", "low"),
    { reasoning_effort: "low" },
  );

  // OpenRouter
  assert.deepEqual(
    resolveThinkingFields("https://openrouter.ai/api/v1", "google/gemini-2.5-flash", "off"),
    { reasoning: { enabled: false } },
  );
  assert.deepEqual(
    resolveThinkingFields("https://openrouter.ai/api/v1", "anthropic/claude-sonnet-4", "medium"),
    { reasoning: { effort: "medium" } },
  );

  // Known non-reasoning models return null; unknown custom aliases default to enable_thinking with 400/422 fallback
  assert.equal(resolveThinkingFields("https://api.openai.com/v1", "gpt-4o-mini", "off"), null);
  assert.equal(resolveThinkingFields("https://api.deepseek.com/v1", "deepseek-chat", "off"), null);
  assert.equal(resolveThinkingFields("https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-turbo", "off"), null);
  assert.deepEqual(resolveThinkingFields("https://custom-relay.example.com/v1", "custom-fast-model", "off"), { enable_thinking: false });
  assert.equal(resolveThinkingFields("https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen3.7-flash", "auto"), null);
});

test("isThinkingParamError recognizes 400/422 unknown-parameter errors across gateways", () => {
  assert.equal(isThinkingParamError(400, '{"error":"Unknown parameter: enable_thinking"}'), true);
  assert.equal(isThinkingParamError(422, '{"detail":[{"type":"extra_forbidden","loc":["body","reasoning_effort"]}]}'), true);
  assert.equal(isThinkingParamError(400, '{"error":{"message":"Unrecognized request argument supplied"}}'), true);
  assert.equal(isThinkingParamError(401, "Invalid API key"), false);
  assert.equal(isThinkingParamError(500, "thinking timeout"), false);
});

test("stripThinkTags removes prepended reasoning tags without corrupting JSON or plain text", () => {
  assert.equal(
    stripThinkTags('<think>internal reasoning</think>\n{"translatedText":"Hello","sourceLang":"zh"}'),
    '{"translatedText":"Hello","sourceLang":"zh"}',
  );
  assert.equal(stripThinkTags("Hello world"), "Hello world");
  assert.equal(stripThinkTags("<THINK>step 1</THINK>  Bonjour"), "Bonjour");
});
