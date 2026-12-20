import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { KbAsset, KbEntry } from "../../../src/kb-types.ts";
import {
  buildStaticSystemPrefix,
  CORE_STRATEGY_COUNT,
  estimateTokens,
  filterAllowedAssets,
  getDeepCard,
  INLINE_FACTS_BUDGET_TOKENS,
  loadSkillBaseplate,
  resetSkillBaseplateCache,
  postCheckReplyText,
  PREFIX_BUDGET_TOKENS,
  selectDeepCards,
  SKILL_VERSION,
} from "./index.ts";

function makeEntry(overrides: Partial<KbEntry> & { id: string; kind: "rule" | "fact" }): KbEntry {
  return {
    companyId: "c1",
    topic: "general",
    title: "Title",
    content: "Content",
    searchAliases: "",
    priority: 100,
    status: "active",
    sourceRef: "test",
    updatedAt: "2026-12-19T00:00:00Z",
    ...overrides,
  };
}

function makeAsset(overrides: Partial<KbAsset> & { id: string; filename: string; sendPolicy: KbAsset["sendPolicy"] }): KbAsset {
  return {
    companyId: "c1",
    assetHash: null,
    relativePath: overrides.filename,
    title: overrides.filename,
    useCase: "general",
    cautionNote: "",
    updatedAt: "2026-12-19T00:00:00Z",
    ...overrides,
  };
}

test("universal skill baseplate loads five starter cards with zero solar/Meta hardcoding leaks", () => {
  const skill = loadSkillBaseplate();
  assert.equal(skill.version, SKILL_VERSION);
  assert.deepEqual(skill.deepCards.map(card => card.id), ["C01-03", "C01-04", "C04-01", "C04-02", "C06-02"]);
  assert.equal(CORE_STRATEGY_COUNT, 12);
  assert.ok(getDeepCard("C01-04")?.title.length);
  assert.equal(getDeepCard("C04-02")?.module, "04");
  assert.equal(getDeepCard("C08-06"), undefined);

  // Ensure common rules and core strategies are fully industry-agnostic (no solar/Meta leaks)
  const universalText = `${skill.commonRules}\n${skill.core12Strategies}`;
  for (const leaked of ["鸿依光伏", "JAM66D45", "590W", "mbs_send", "project.config.json", "Paul Zhou"]) {
    assert.equal(universalText.includes(leaked), false, `unexpected leak: ${leaked}`);
  }
});

test("optional card packs override starter content and support unmounting", t => {
  const dir = mkdtempSync(join(tmpdir(), "vela-pack-"));
  const env = { ...process.env };
  t.after(() => {
    process.env = env;
    resetSkillBaseplateCache();
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.VELA_SKILL_PACK_DIR = dir;
  resetSkillBaseplateCache();
  const starter = loadSkillBaseplate();
  assert.equal(starter.deepCards.length, 5);
  const card = { ...starter.deepCards[0], id: "C99-01", triggerKeywords: ["sample-trigger"] };
  const pack = JSON.stringify({ version: "test-pack", cardCount: 1, cards: [card] });
  writeFileSync(join(dir, "cards.json"), pack);
  writeFileSync(join(dir, "common-rules.md"), "sample rules");
  resetSkillBaseplateCache();
  assert.equal(loadSkillBaseplate().commonRules, "sample rules");
  assert.equal(loadSkillBaseplate().core12Strategies, starter.core12Strategies);
  assert.equal(selectDeepCards({ messages: [], userIntent: "sample-trigger" })[0].card.id, card.id);
  writeFileSync(join(dir, "deep-57-cards.json"), pack.replace("test-pack", "priority"));
  writeFileSync(join(dir, "core-12-strategies.md"), "sample strategies");
  resetSkillBaseplateCache();
  assert.equal(loadSkillBaseplate().version, "priority");
  assert.equal(loadSkillBaseplate().core12Strategies, "sample strategies");
  process.env.VELA_SKILL_CARDS_FILE = join(dir, "cards.json");
  delete process.env.VELA_SKILL_PACK_DIR;
  resetSkillBaseplateCache();
  assert.equal(loadSkillBaseplate().version, "test-pack");
  delete process.env.VELA_SKILL_CARDS_FILE;
  resetSkillBaseplateCache();
  assert.deepEqual(loadSkillBaseplate(), starter);
});

test("selectDeepCards routes inquiry and competitor comparison accurately", () => {
  const priceList = selectDeepCards({
    messages: [{ direction: "in", text: "Hi, please send me your price list and catalog" }],
    crmStage: "S1",
  });
  assert.equal(priceList[0]?.card.id, "C01-04");

  const competitor = selectDeepCards({
    messages: [{ direction: "in", text: "Another competitor gave me a lower price for the same drawing" }],
    crmStage: "S3",
  });
  assert.equal(competitor[0]?.card.id, "C04-02");
});

test("buildStaticSystemPrefix is byte-identical, excludes forbidden assets, and adapts inline vs indexed mode", () => {
  const rules = [
    makeEntry({ id: "r2", kind: "rule", topic: "payment", title: "付款条款", content: "50% 定金 + 发货前 50%", priority: 20 }),
    makeEntry({ id: "r1", kind: "rule", topic: "identity", title: "身份口径", content: "不自称工厂", priority: 10 }),
    makeEntry({ id: "r3", kind: "rule", topic: "old", title: "已废弃", content: "旧规则", status: "deprecated", priority: 1 }),
  ];
  const smallFacts = [
    makeEntry({ id: "f1", kind: "fact", topic: "shipping", title: "海运时效", content: "上海到目的港 5-12 天", priority: 10 }),
  ];
  const assets = [
    makeAsset({ id: "a1", filename: "warehouse.jpg", sendPolicy: "allow", useCase: "看现货" }),
    makeAsset({ id: "a2", filename: "secret_cost.jpg", sendPolicy: "forbidden", useCase: "内部成本" }),
  ];

  const first = buildStaticSystemPrefix({ entries: [...rules, ...smallFacts], assets });
  const reversed = buildStaticSystemPrefix({ entries: [...smallFacts, ...rules].reverse(), assets: [...assets].reverse() });
  assert.equal(first.prefixHash, reversed.prefixHash);
  assert.equal(first.systemPrompt, reversed.systemPrompt);
  assert.equal(first.mode, "inline");
  assert.deepEqual(first.inlinedFactIds, ["f1"]);
  assert.deepEqual(first.inlinedAssetIds, ["a1"]);
  assert.ok(!first.systemPrompt.includes("secret_cost.jpg"));
  assert.ok(!first.systemPrompt.includes("旧规则"));
  assert.ok(first.estimatedTokens <= PREFIX_BUDGET_TOKENS);

  // Large fact catalog automatically switches from inline to indexed mode
  const bigFacts = Array.from({ length: 40 }, (_, i) =>
    makeEntry({
      id: `big-${i}`,
      kind: "fact",
      topic: `topic-${i % 8}`,
      title: `规格与市场事实 ${i}`,
      content: "详细技术参数与各地清关要求说明".repeat(30),
      priority: i,
    }),
  );
  const indexed = buildStaticSystemPrefix({
    entries: [...rules, ...bigFacts],
    assets,
    inlineFactsBudgetTokens: INLINE_FACTS_BUDGET_TOKENS,
  });
  assert.equal(indexed.mode, "indexed");
  assert.deepEqual(indexed.inlinedFactIds, []);
  assert.ok(indexed.topicIndex.length === 8);
  assert.ok(indexed.estimatedTokens <= PREFIX_BUDGET_TOKENS);
  assert.ok(estimateTokens("测试abc") > 0);
});

test("B2/B3 regression: higher priority rules win under budget and a single huge rule never exceeds hard prefix budget", () => {
  // B2: 40 low-priority P1 filler rules + 1 critical P100 redline
  const fillers = Array.from({ length: 40 }, (_, i) =>
    makeEntry({
      id: `filler-${i}`,
      kind: "rule",
      topic: "misc",
      title: `低优填充规则 ${i}`,
      content: "这是一段用来撑满预算的普通补充说明文字，用于验证高优红线不会被低优规则挤掉。".repeat(8),
      priority: 1,
    }),
  );
  const redline = makeEntry({
    id: "critical-redline",
    kind: "rule",
    topic: "prohibition",
    title: "核心禁售红线",
    content: "绝对禁止向目标国销售受限型号，严禁宣称自有工厂。",
    priority: 100,
  });
  const prioritized = buildStaticSystemPrefix({ entries: [...fillers, redline], assets: [] });
  assert.equal(prioritized.rulesTruncated, true);
  assert.ok(prioritized.systemPrompt.includes("核心禁售红线"));
  assert.ok(prioritized.estimatedTokens <= PREFIX_BUDGET_TOKENS);

  // B3: Single massive 24,000-char rule MUST be clipped within hard PREFIX_BUDGET_TOKENS and report rulesTruncated=true
  const hugeRule = makeEntry({
    id: "huge-rule",
    kind: "rule",
    topic: "giant",
    title: "超长单条规则",
    content: "超长业务红线与条款正文内容。".repeat(2000),
    priority: 100,
  });
  const bounded = buildStaticSystemPrefix({ entries: [hugeRule], assets: [] });
  assert.equal(bounded.rulesTruncated, true);
  assert.ok(bounded.estimatedTokens <= PREFIX_BUDGET_TOKENS, `got ${bounded.estimatedTokens} > ${PREFIX_BUDGET_TOKENS}`);
  assert.ok(bounded.systemPrompt.includes("已按预算节选"));
});

test("postCheckReplyText strips AI fingerprints, flags poison phrases, and filterAllowedAssets blocks forbidden items", () => {
  const checked = postCheckReplyText(
    "Certainly! **Model X** (standard) — USD 12/pc. Any update? Also factory direct.",
    { extraBanTerms: ["factory direct"] },
  );
  assert.ok(!checked.cleanedText.includes("**"));
  assert.ok(!checked.cleanedText.includes("—"));
  assert.ok(!checked.cleanedText.includes("(standard)"));
  assert.ok(checked.warnings.some(w => w.includes("Certainly")));
  assert.ok(checked.warnings.some(w => w.includes("Any update?")));
  assert.ok(checked.warnings.some(w => w.includes("factory direct")));

  // Preserve valid model/range hyphens
  const modelKeep = postCheckReplyText("Model ABC-200 handles 50-100kg smoothly");
  assert.equal(modelKeep.cleanedText, "Model ABC-200 handles 50-100kg smoothly");
  assert.equal(modelKeep.warnings.length, 0);

  const filtered = filterAllowedAssets(
    ["a1", "a2", "nonexistent"],
    [
      makeAsset({ id: "a1", filename: "ok.png", sendPolicy: "allow" }),
      makeAsset({ id: "a2", filename: "banned.png", sendPolicy: "forbidden" }),
    ],
  );
  assert.deepEqual(filtered.map(a => a.id), ["a1"]);
});
