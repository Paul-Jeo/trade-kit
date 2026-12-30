import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {
  SALES_SOP_ROADMAP_STEPS,
  getArticlesBySection,
} from './manifest.ts';
import {parseTradeGuideMarkdown} from './markdown.ts';
import {
  buildSalesScriptCatalog,
  filterSalesScripts,
  getAvailableScriptChips,
  getSalesStepChipId,
  getSalesStepTone,
  splitScriptPlaceholders,
} from './script-matrix.ts';

const readGuide = (contentFile: string) =>
  readFileSync(join('src/trade-guide', contentFile), 'utf8');

test('splitScriptPlaceholders highlights curly-brace slots safely and preserves verbatim plain text', () => {
  assert.deepEqual(splitScriptPlaceholders(''), []);
  assert.deepEqual(splitScriptPlaceholders('Plain text without braces.'), [
    {text: 'Plain text without braces.', isSlot: false},
  ]);

  const sample =
    'For {目标国} orders, CIF {港口} runs around {已核实低位}–{已核实高位} ({verified location/capacity}).';
  const segments = splitScriptPlaceholders(sample);
  assert.equal(segments.map(s => s.text).join(''), sample);
  assert.deepEqual(
    segments.filter(s => s.isSlot).map(s => s.text),
    ['{目标国}', '{港口}', '{已核实低位}', '{已核实高位}', '{verified location/capacity}'],
  );

  // Empty braces, unmatched braces, and multiline spans stay plain text (zero broken slots)
  const edge = 'Keep {} and {unclosed and line1\nline2} as plain text, only {港口} highlights.';
  const edgeSegs = splitScriptPlaceholders(edge);
  assert.equal(edgeSegs.map(s => s.text).join(''), edge);
  assert.deepEqual(
    edgeSegs.filter(s => s.isSlot).map(s => s.text),
    ['{港口}'],
  );
});

test('parseTradeGuideMarkdown maps INFO, TIP, and WARNING callout tones distinctly', () => {
  const md = [
    '> [!INFO] 原则',
    '> 先给价值再换条件。',
    '',
    '> [!TIP] 正解',
    '> 一次交齐装柜数据。',
    '',
    '> [!WARNING] 红线',
    '> 严禁首轮裸甩底价。',
  ].join('\n');

  const doc = parseTradeGuideMarkdown(md);
  const callouts = doc.blocks.filter(b => b.type === 'callout');
  assert.equal(callouts.length, 3);
  assert.deepEqual(
    callouts.map(c => ({tone: c.tone, title: c.title})),
    [
      {tone: 'info', title: '原则'},
      {tone: 'tip', title: '正解'},
      {tone: 'warn', title: '红线'},
    ],
  );
});

test('buildSalesScriptCatalog aggregates all 218 sales scripts with unique UIDs and lossless placeholder splitting', () => {
  const salesArticles = getArticlesBySection('sales');
  const catalog = buildSalesScriptCatalog(salesArticles, readGuide);

  assert.equal(catalog.length, 218, 'Expected all 218 real scripts across the 16 sales articles');
  assert.equal(new Set(catalog.map(e => e.uid)).size, catalog.length, 'Every script entry must have a unique UID');

  let withPlaceholders = 0;
  for (const entry of catalog) {
    assert.ok(entry.stageLabel.length > 0);
    assert.ok(entry.searchableText.length > 0);
    const segs = splitScriptPlaceholders(entry.block.text);
    assert.equal(
      segs.map(s => s.text).join(''),
      entry.block.text,
      `Placeholder split must roundtrip verbatim for ${entry.uid}`,
    );
    if (segs.some(s => s.isSlot)) withPlaceholders++;
  }
  assert.ok(withPlaceholders >= 150, `Expected >= 150 scripts with placeholders, got ${withPlaceholders}`);
});

test('filterSalesScripts preserves current-doc default scope (8 on overview), full-section switch (218), chips, and multi-token search', () => {
  const salesArticles = getArticlesBySection('sales');
  const catalog = buildSalesScriptCatalog(salesArticles, readGuide);

  // Default current scope on chat-sop-overview returns exact 8 scripts
  const overviewCurrent = filterSalesScripts(catalog, {
    scope: 'current',
    activeSlug: 'chat-sop-overview',
    chipId: 'all',
    query: '',
  });
  assert.equal(overviewCurrent.length, 8);

  // Full sales section returns all 218 scripts
  const allSales = filterSalesScripts(catalog, {
    scope: 'all',
    activeSlug: 'chat-sop-overview',
    chipId: 'all',
    query: '',
  });
  assert.equal(allSales.length, 218);

  // Available chips in full-section scope all have non-zero truthful counts
  const allChips = getAvailableScriptChips(catalog, 'all', 'chat-sop-overview');
  assert.equal(allChips[0].id, 'all');
  assert.equal(allChips[0].count, 218);
  assert.ok(allChips.length >= 8, 'Expected all stage/scene chips to populate');
  for (const chip of allChips) {
    const matched = filterSalesScripts(catalog, {scope: 'all', chipId: chip.id});
    assert.equal(matched.length, chip.count, `Chip ${chip.id} count must match filtered results`);
  }

  // Multi-token keyword filtering (CIF / MOQ / 砍价)
  const cifHits = filterSalesScripts(catalog, {scope: 'all', query: 'CIF'});
  assert.ok(cifHits.length > 0 && cifHits.length < 218);
  assert.ok(cifHits.every(e => e.searchableText.includes('cif')));

  const bargainHits = filterSalesScripts(catalog, {scope: 'all', chipId: 'bargain', query: '砍价'});
  assert.ok(bargainHits.length > 0);
  assert.ok(bargainHits.every(e => e.matchedChips.includes('bargain') && e.searchableText.includes('砍价')));

  const noHits = filterSalesScripts(catalog, {scope: 'all', query: '不存在的测试检索词XYZ'});
  assert.equal(noHits.length, 0);

  // Step rail tones and step-to-chip routing cover all 8 roadmap steps
  for (const step of SALES_SOP_ROADMAP_STEPS) {
    assert.ok(getSalesStepTone(step.step).length > 0);
    const chipId = getSalesStepChipId(step.slug);
    assert.notEqual(chipId, 'all', `Step ${step.step} must map to a specific filter chip`);
  }
});
