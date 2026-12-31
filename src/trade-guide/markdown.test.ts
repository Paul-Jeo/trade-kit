import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {
  DEFAULT_TRADE_GUIDE_SECTION,
  SALES_SOP_ROADMAP_STEPS,
  TRADE_GUIDE_ARTICLES,
  TRADE_GUIDE_LAST_ARTICLE_KEY,
  TRADE_GUIDE_SECTIONS,
  getAdjacentTradeGuideArticles,
  getArticlesBySection,
  getGroupedTradeGuideArticles,
  getTradeGuideSection,
  readLastTradeGuideArticle,
  resolveTradeGuideArticle,
  resolveTradeGuideAssetUrlFromMap,
  resolveTradeGuideRoute,
  resolveTradeGuideSection,
  saveLastTradeGuideArticle,
  tradeGuidePath,
  tradeGuideSectionHasArticles,
  validateTradeGuideManifest,
} from './manifest.ts';
import {getTradeGuideMarkdown, resolveTradeGuideAssetUrl} from './content-bundle.ts';
import {
  buildTradeGuideSearchIndex,
  extractScriptBlocks,
  inlineToPlainText,
  parseInlineMarkdown,
  parseTradeGuideMarkdown,
  sanitizeImageSrc,
  sanitizeLinkUrl,
  searchTradeGuide,
  splitHighlightSegments,
} from './markdown.ts';

const FORBIDDEN_PUBLIC_TERMS: readonly {label: string; pattern: RegExp}[] = [
  {label: 'kcnmzttt7itr', pattern: /kcnmzttt7itr/i},
  {label: 'feishu.cn/file', pattern: /feishu\.cn\/file/i},
  {label: '苏州市', pattern: /苏州市/},
  {label: 'Suzhou', pattern: /Suzhou/i},
  {label: '太仓', pattern: /太仓/},
  {label: 'Taicang', pattern: /Taicang/i},
  {label: '8000㎡', pattern: /8,?000\s*㎡/},
  {label: '8,000 sqm', pattern: /8,?000\s*(?:sqm|m²|m2)/i},
  {label: '晶科', pattern: /晶科/},
  {label: 'Jinko', pattern: /Jinko/i},
  {label: '水晶牌', pattern: /水晶牌/},
  {label: '河北仓库', pattern: /河北仓库/},
  {label: '蒸汽发生器', pattern: /蒸汽发生器/},
];

const RESIDUAL_FEISHU_XML_RE = /<\/?(?:title|callout|grid|column|whiteboard)\b/i;

const SCRIPT_REQUIRED_SALES_SLUGS = new Set([
  'chat-sop-overview',
  'step-1-research-icebreak',
  'step-2-give-first-discovery',
  'step-3-verify-sample',
  'step-4-value-quote-terms',
  'step-5-bargain-objections',
  'step-6-ghosting-revival',
  'step-7-closing-payment',
  'step-8-delivery-complaints',
  'tool-ammo-and-hooks',
  'full-dialogue-demo',
  'special-call-video-expo',
  'prospecting-opener-three-touches',
  'prospecting-cold-calling',
]);

test('manifest contract defines 4 non-empty sections, 23 Feishu SOP docs, 21 localized images, and zero forbidden terms', () => {
  assert.deepEqual(validateTradeGuideManifest(), []);
  assert.deepEqual(
    TRADE_GUIDE_SECTIONS.map(s => ({id: s.id, label: s.label})),
    [
      {id: 'intro', label: '外贸入门'},
      {id: 'workflow', label: '外贸流程'},
      {id: 'marketing', label: '外贸营销'},
      {id: 'sales', label: '外贸销售'},
    ],
  );
  assert.equal(DEFAULT_TRADE_GUIDE_SECTION, 'sales');
  assert.equal(resolveTradeGuideSection('INTRO'), 'intro');
  assert.equal(resolveTradeGuideSection('workflow'), 'workflow');
  assert.equal(resolveTradeGuideSection('marketing'), 'marketing');
  assert.equal(resolveTradeGuideSection('sales'), 'sales');
  assert.equal(resolveTradeGuideSection('nonexistent'), 'sales');

  // All 4 sections are populated with exact article counts (4 + 2 + 1 + 16 = 23)
  assert.equal(TRADE_GUIDE_ARTICLES.length, 23);
  const expectedCounts = {intro: 4, workflow: 2, marketing: 1, sales: 16} as const;
  for (const [id, count] of Object.entries(expectedCounts) as Array<[keyof typeof expectedCounts, number]>) {
    assert.equal(tradeGuideSectionHasArticles(id), true, `Section ${id} must have articles`);
    assert.equal(getArticlesBySection(id).length, count, `Section ${id} must have ${count} articles`);
    assert.ok(resolveTradeGuideArticle(id), `Section ${id} must resolve a default article`);
  }

  // sales default article is chat-sop-overview (客户聊天 SOP)
  const salesArticles = getArticlesBySection('sales');
  const defaultSales = salesArticles[0];
  assert.equal(defaultSales.slug, 'chat-sop-overview');
  assert.equal(defaultSales.title, '客户聊天 SOP');
  assert.equal(defaultSales.source, 'feishu-sync');
  assert.equal(tradeGuidePath('sales', defaultSales.slug), '/trade-guide/sales/chat-sop-overview');
  assert.equal(resolveTradeGuideArticle('sales', defaultSales.slug)?.slug, 'chat-sop-overview');
  assert.equal(resolveTradeGuideArticle('sales', 'unknown-slug')?.slug, 'chat-sop-overview');

  // Build disk asset map matching Vite import.meta.glob keys
  const diskAssetMap: Record<string, string> = {};
  for (const section of TRADE_GUIDE_SECTIONS) {
    const imgDir = join('src/trade-guide/content', section.id, 'images');
    if (!existsSync(imgDir)) continue;
    for (const file of readdirSync(imgDir)) {
      if (/\.(?:png|jpe?g|webp|gif|svg)$/i.test(file)) {
        diskAssetMap[`./content/${section.id}/images/${file}`] = `/assets/${file}`;
      }
    }
  }
  assert.equal(Object.keys(diskAssetMap).length, 21, 'Expected exactly 21 localized images on disk');

  const referencedAssets = new Set<string>();
  for (const article of TRADE_GUIDE_ARTICLES) {
    const mdPath = join('src/trade-guide', article.contentFile);
    assert.equal(existsSync(mdPath), true, `Missing markdown file on disk: ${mdPath}`);
    const raw = readFileSync(mdPath, 'utf8');
    assert.ok(raw.trim().length > 100, `Markdown file appears empty: ${mdPath}`);

    // Zero residual Feishu XML tags
    assert.equal(RESIDUAL_FEISHU_XML_RE.test(raw), false, `Residual Feishu XML tag in ${article.contentFile}`);

    // Zero public-repo forbidden terms
    for (const {label, pattern} of FORBIDDEN_PUBLIC_TERMS) {
      assert.equal(pattern.test(raw), false, `Forbidden term "${label}" found in ${article.contentFile}`);
    }

    const parsed = parseTradeGuideMarkdown(raw);
    // Unique TOC anchors matching heading blocks
    const tocIds = parsed.toc.map(item => item.id);
    assert.equal(new Set(tocIds).size, tocIds.length, `Duplicate TOC anchors in ${article.contentFile}`);
    const headings = parsed.blocks.filter(block => block.type === 'heading').filter(h => h.level !== 1);
    assert.deepEqual(parsed.toc, headings.map(({id, level, text, number}) => ({id, level, text, number})));
    assert.equal(new Set(parsed.toc.map(item => item.number)).size, headings.length, mdPath);
    for (const item of parsed.toc) {
      assert.match(item.number, /^[1-9]\d*(?:\.[1-9]\d*){0,2}$/);
      assert.equal(item.number.split('.').length, item.level - 1);
      assert.doesNotMatch(item.text, /^(?:[①-⑳]|\d+[、.]|（\d+）|[一二三四五六七八九十]+、)/);
    }

    // Zero unparsed single-dash Feishu table dividers leaked into paragraph blocks
    for (const block of parsed.blocks) {
      if (block.type === 'paragraph') {
        const text = inlineToPlainText(block.children);
        assert.equal(/\|-\|-\|/.test(text), false, `Unparsed Feishu table divider in ${article.contentFile}`);
      }
    }

    // Every relative image resolves via resolveTradeGuideAssetUrlFromMap and exists on disk
    for (const block of parsed.blocks) {
      if (block.type !== 'figure') continue;
      const resolvedUrl = resolveTradeGuideAssetUrlFromMap(block.src, article.contentFile, diskAssetMap);
      assert.ok(resolvedUrl, `Unresolved image "${block.src}" in ${article.contentFile}`);
      referencedAssets.add(resolvedUrl);
    }

    // All practical sales SOP docs parse copyable script blocks
    if (article.section === 'sales' && SCRIPT_REQUIRED_SALES_SLUGS.has(article.slug)) {
      assert.ok(
        extractScriptBlocks(parsed).length > 0,
        `Expected copyable script blocks in sales SOP doc: ${article.slug}`,
      );
    }
    if (article.slug === 'chat-sop-overview') {
      assert.ok(parsed.blocks.filter(b => b.type === 'table').length >= 3, 'chat-sop-overview must parse GFM tables');
    }
  }

  assert.equal(referencedAssets.size, 21, 'All 21 localized images must be referenced across the 23 docs');
});

test('validateTradeGuideManifest catches duplicate slugs, unknown sections, and malformed metadata', () => {
  const errs = validateTradeGuideManifest(TRADE_GUIDE_SECTIONS, [
    {
      section: 'unknown' as 'sales',
      slug: 'Bad_Slug!',
      title: '',
      summary: '',
      order: 1,
      tags: [],
      updatedAt: '2026/12/30',
      readMinutes: 0,
      source: 'starter-demo',
      contentFile: 'notes.txt',
    },
  ]);
  assert.ok(errs.some(e => e.includes('Unknown section')));
  assert.ok(errs.some(e => e.includes('Invalid slug format')));
  assert.ok(errs.some(e => e.includes('Empty title')));
  assert.ok(errs.some(e => e.includes('Invalid contentFile')));
  assert.ok(errs.some(e => e.includes('Invalid updatedAt')));
  assert.ok(errs.some(e => e.includes('Invalid readMinutes')));
});

test('XSS sanitization blocks raw HTML tags, javascript:/data:/vbscript: links, and unsafe image URLs', () => {
  assert.equal(sanitizeLinkUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeLinkUrl('  JaVa\tScRiPt:alert(1)'), null);
  assert.equal(sanitizeLinkUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeLinkUrl('vbscript:msgbox(1)'), null);
  assert.equal(sanitizeLinkUrl('//evil.example/phish'), null);
  assert.deepEqual(sanitizeLinkUrl('https://example.com/docs'), {href: 'https://example.com/docs', external: true});
  assert.deepEqual(sanitizeLinkUrl('mailto:sales@example.com'), {href: 'mailto:sales@example.com', external: false});
  assert.deepEqual(sanitizeLinkUrl('#tg-section-1'), {href: '#tg-section-1', external: false});
  assert.deepEqual(sanitizeLinkUrl('/trade-guide/sales'), {href: '/trade-guide/sales', external: false});

  assert.equal(sanitizeImageSrc('javascript:alert(1)'), null);
  assert.equal(sanitizeImageSrc('data:image/svg+xml,<svg onload=alert(1)>'), null);
  assert.equal(sanitizeImageSrc('../../../etc/passwd.png'), null);
  assert.equal(sanitizeImageSrc('./bad.html'), null);
  assert.equal(sanitizeImageSrc('./fb-funnel-diagram.svg'), './fb-funnel-diagram.svg');
  assert.equal(sanitizeImageSrc('https://cdn.example.com/diagram.png'), 'https://cdn.example.com/diagram.png');

  const maliciousMd = [
    '<script>alert("xss")</script>',
    '',
    'Click [safe](https://example.com) and [evil](javascript:alert(1)) and [data](data:text/html,boom).',
    '',
    '![evil-img](javascript:alert(1))',
    '![data-img](data:image/svg+xml,<svg/onload=alert(1)>)',
    '![ok-img](./fb-funnel-diagram.svg)',
  ].join('\n');

  const doc = parseTradeGuideMarkdown(maliciousMd);
  // Raw HTML stays as plain text node (rendered safely by React without innerHTML)
  assert.equal(doc.blocks[0]?.type, 'paragraph');
  if (doc.blocks[0]?.type === 'paragraph') {
    assert.equal(inlineToPlainText(doc.blocks[0].children), '<script>alert("xss")</script>');
  }

  // Only safe link creates a link node; javascript: and data: links downgrade to plain text
  const links: string[] = [];
  for (const block of doc.blocks) {
    if (block.type === 'paragraph') {
      for (const node of block.children) {
        if (node.type === 'link') links.push(node.href);
      }
    }
  }
  assert.deepEqual(links, ['https://example.com/']);

  // Only safe image creates a figure block
  const figures = doc.blocks.filter(b => b.type === 'figure');
  assert.equal(figures.length, 1);
  assert.equal(figures[0].src, './fb-funnel-diagram.svg');
});

test('heading numbers increment and reset at each parent, leaving the article title alone', () => {
  const doc = parseTradeGuideMarkdown('# Title\n## A\n### B\n#### C\n#### D\n### E\n## F\n### G\n#### H');
  assert.deepEqual(doc.toc.map(item => item.number), ['1', '1.1', '1.1.1', '1.1.2', '1.2', '2', '2.1', '2.1.1']);
});

test('missing heading ancestors start at one without reusing numbers', () => {
  const doc = parseTradeGuideMarkdown('### A\n#### B\n## C\n#### D\n### E');
  assert.deepEqual(doc.toc.map(item => item.number), ['1.1', '1.1.1', '2', '2.1.1', '2.2']);
});

test('manual heading markers are removed while business quantities and inline formatting survive', () => {
  const titles = ['1. **报价**', '1、付款', '2.1 交期', '（1）订舱', '一、物流', '⑦ 记下来'];
  const quantities = ['550W', '3 分钟', '8 条心法', '第 1 步', '八条核心心法', '2.5kg'];
  const doc = parseTradeGuideMarkdown([...titles, ...quantities].map(title => '## ' + title).join('\n'));
  const expected = ['报价', '付款', '交期', '订舱', '物流', '记下来', ...quantities];
  assert.deepEqual(doc.toc.map(item => item.text), expected);
  assert.deepEqual(doc.blocks.filter(b => b.type === 'heading').map(h => inlineToPlainText(h.children)), expected);
});

test('markdown parser deduplicates heading anchors, parses scripts/tables/callouts, and powers full-text search', () => {
  const sample = [
    '## 常见问题',
    '### 常见问题',
    '## 常见问题',
    '',
    '> [!WARNING] 报价红线',
    '> 未拿到书面保价单前，不口头承诺 DDP 一口价。',
    '',
    '```script label="试单话术" lang="EN" note="先给台阶"',
    'We can support 100 pcs trial order.',
    '```',
    '',
    '| 术语 | 风险节点 |',
    '| --- | --- |',
    '| FOB | 起运港装船 |',
  ].join('\n');

  const parsed = parseTradeGuideMarkdown(sample);
  assert.equal(parsed.toc.length, 3);
  assert.equal(new Set(parsed.toc.map(t => t.id)).size, 3, 'Duplicate heading texts must produce unique anchor IDs');
  assert.equal(parsed.toc[0].level, 2);
  assert.equal(parsed.toc[1].level, 3);

  const scripts = extractScriptBlocks(parsed);
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].label, '试单话术');
  assert.equal(scripts[0].lang, 'EN');
  assert.equal(scripts[0].note, '先给台阶');
  assert.equal(scripts[0].text, 'We can support 100 pcs trial order.');

  const inline = parseInlineMarkdown('Use **bold**, *italic*, and `MOQ`');
  assert.equal(inlineToPlainText(inline), 'Use bold, italic, and MOQ');

  // Cross-section search using real manifest + disk markdown
  const index = buildTradeGuideSearchIndex(TRADE_GUIDE_SECTIONS, TRADE_GUIDE_ARTICLES, file =>
    readFileSync(join('src/trade-guide', file), 'utf8'),
  );
  const moqHits = searchTradeGuide(index, 'MOQ');
  assert.ok(moqHits.length >= 1, 'Expected cross-section hits for MOQ');
  assert.ok(moqHits.some(hit => hit.article.slug === 'step-2-give-first-discovery'));
  assert.match(moqHits[0].snippet, /MOQ/i);

  const emptyHits = searchTradeGuide(index, '不存在的冷门术语XYZ');
  assert.equal(emptyHits.length, 0);

  const segments = splitHighlightSegments('化解 MOQ 异议话术', 'moq');
  assert.deepEqual(segments, [
    {text: '化解 ', matched: false},
    {text: 'MOQ', matched: true},
    {text: ' 异议话术', matched: false},
  ]);
});

test('R1 B1 regression: relative image paths resolve per article directory and reject traversal or unknown assets', () => {
  const mockAssets: Record<string, string> = {
    './content/sales/images/cover.png': '/assets/sales-cover-111.png',
    './content/marketing/images/cover.png': '/assets/marketing-cover-222.png',
    './content/sales/fb-funnel-diagram.svg': '/assets/fb-funnel-333.svg',
  };

  // Same relative path resolves to distinct bundled URLs per article directory
  const salesCover = resolveTradeGuideAssetUrlFromMap('./images/cover.png', 'content/sales/doc.md', mockAssets);
  const marketingCover = resolveTradeGuideAssetUrlFromMap('./images/cover.png', 'content/marketing/doc.md', mockAssets);
  assert.equal(salesCover, '/assets/sales-cover-111.png');
  assert.equal(marketingCover, '/assets/marketing-cover-222.png');
  assert.notEqual(salesCover, marketingCover);

  // Bare relative paths without ./ prefix also sanitize & resolve cleanly
  assert.equal(sanitizeImageSrc('images/cover.png'), './images/cover.png');
  assert.equal(resolveTradeGuideAssetUrlFromMap('images/cover.png', 'content/sales/doc.md', mockAssets), '/assets/sales-cover-111.png');

  // Traversal outside content/, unknown files, backslashes, and unsafe schemes return null
  assert.equal(resolveTradeGuideAssetUrlFromMap('../../secret.png', 'content/sales/doc.md', mockAssets), null);
  assert.equal(resolveTradeGuideAssetUrlFromMap('../../../etc/passwd.png', 'content/sales/doc.md', mockAssets), null);
  assert.equal(resolveTradeGuideAssetUrlFromMap('./images/missing.png', 'content/sales/doc.md', mockAssets), null);
  assert.equal(resolveTradeGuideAssetUrlFromMap('.\\images\\cover.png', 'content/sales/doc.md', mockAssets), null);
  assert.equal(resolveTradeGuideAssetUrlFromMap('javascript:alert(1)', 'content/sales/doc.md', mockAssets), null);
  assert.equal(resolveTradeGuideAssetUrlFromMap('https://cdn.example.com/ok.png', 'content/sales/doc.md', mockAssets), 'https://cdn.example.com/ok.png');

  // Node native test import of content-bundle.ts does not throw (import.meta.glob guarded)
  assert.equal(typeof getTradeGuideMarkdown, 'function');
  assert.equal(typeof resolveTradeGuideAssetUrl, 'function');
  assert.equal(resolveTradeGuideAssetUrl('./images/missing.png', 'content/sales/doc.md'), null);
});

test('R1 B3 regression: mixed-case section route (/trade-guide/SaLeS) keeps section, label, and article aligned on sales', () => {
  assert.equal(getTradeGuideSection('SaLeS').id, 'sales');
  assert.equal(getArticlesBySection('SaLeS').length, 16);

  const resolved = resolveTradeGuideRoute('SaLeS');
  assert.equal(resolved.sectionId, 'sales');
  assert.equal(resolved.section.label, '外贸销售');
  assert.equal(resolved.article?.slug, 'chat-sop-overview');
  assert.equal(resolved.canonicalPath, '/trade-guide/sales/chat-sop-overview');
  assert.equal(resolved.needsRedirect, true);

  const canonical = resolveTradeGuideRoute('sales', 'chat-sop-overview');
  assert.equal(canonical.sectionId, 'sales');
  assert.equal(canonical.needsRedirect, false);
});

test('R1 B4 regression: backslash root-relative links are rejected and downgraded to plain text', () => {
  assert.equal(sanitizeLinkUrl('/\\other.invalid'), null);
  assert.equal(sanitizeLinkUrl('/\\evil.com/x'), null);
  assert.equal(sanitizeLinkUrl('//other.invalid'), null);
  assert.equal(sanitizeLinkUrl('/trade-guide\\..\\evil'), null);

  const linkDoc = parseTradeGuideMarkdown('Bad [a](/\\other.invalid) [b](//other.invalid) [c](/\\evil.com/x) and [ok](/trade-guide/sales)');
  const parsedLinks: string[] = [];
  for (const block of linkDoc.blocks) {
    if (block.type === 'paragraph') {
      for (const node of block.children) {
        if (node.type === 'link') parsedLinks.push(node.href);
      }
    }
  }
  assert.deepEqual(parsedLinks, ['/trade-guide/sales']);
});

test('R1 B5 regression: CRLF headings with colliding prefix/suffix (A!, A?, A-2) get unique anchor IDs matching TOC', () => {
  const collisionMd = '## A!\r\n\r\n## A?\r\n\r\n## A-2\r\n';
  const collisionDoc = parseTradeGuideMarkdown(collisionMd);
  const ids = collisionDoc.toc.map(t => t.id);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3, `Expected 3 unique anchor IDs, got: ${ids.join(', ')}`);
  const headingIds = collisionDoc.blocks
    .filter(b => b.type === 'heading')
    .map(b => b.id);
  assert.deepEqual(headingIds, ids);
});

test('R1 B6 regression: blank and whitespace-only script fences are skipped with scriptCount === 0', () => {
  const blankScriptMd = [
    '```script label="空白话术" lang="EN"',
    '   ',
    '\t',
    '```',
    '',
    '```script label="空行话术"',
    '```',
  ].join('\n');
  const blankDoc = parseTradeGuideMarkdown(blankScriptMd);
  assert.equal(blankDoc.scripts.length, 0);
  assert.equal(extractScriptBlocks(blankDoc).length, 0);
  assert.equal(blankDoc.blocks.some(b => b.type === 'script'), false);
});

function readJpegDimensions(filePath: string): {width: number; height: number} {
  const buf = readFileSync(filePath);
  assert.equal(buf[0], 0xff, `Not a JPEG: ${filePath}`);
  assert.equal(buf[1], 0xd8, `Not a JPEG: ${filePath}`);
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return {height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7)};
    }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    i += 2 + len;
  }
  throw new Error(`Could not parse JPEG dimensions: ${filePath}`);
}

test('PAUL-19: 18 whiteboard diagrams are cropped cleanly, sales groups/adjacent/roadmap contracts and 12 internal routes hold', () => {
  // 1. All 18 *_wb*.jpg diagrams have been cropped away from 2560x2560 square dead margins
  let wbCount = 0;
  for (const section of TRADE_GUIDE_SECTIONS) {
    const imgDir = join('src/trade-guide/content', section.id, 'images');
    if (!existsSync(imgDir)) continue;
    for (const file of readdirSync(imgDir)) {
      if (!/_wb\d+\.jpg$/i.test(file)) continue;
      wbCount++;
      const {width, height} = readJpegDimensions(join(imgDir, file));
      assert.ok(width > 800 && height > 400, `${file} dimensions look over-cropped: ${width}x${height}`);
      assert.ok(
        width < 2560 && height < 2560,
        `${file} still has uncropped 2560px edge: ${width}x${height}`,
      );
      if (file.startsWith('sales-chat-sop__')) {
        assert.ok(
          width / height > 1.8,
          `${file} should have wide landscape ratio (>1.8) after cropping, got ${(width / height).toFixed(2)}`,
        );
      }
    }
  }
  assert.equal(wbCount, 18, 'Expected exactly 18 whiteboard diagram JPGs');

  // 2. Sales section groups into 3 light groups (9 + 3 + 4 = 16) with shortTitle & navIndex
  const salesGroups = getGroupedTradeGuideArticles('sales');
  assert.deepEqual(
    salesGroups.map(g => ({label: g.label, count: g.items.length})),
    [
      {label: '八步 SOP', count: 9},
      {label: '实战专项', count: 3},
      {label: '主动开发', count: 4},
    ],
  );
  for (const article of TRADE_GUIDE_ARTICLES) {
    assert.ok(article.shortTitle && article.shortTitle.trim().length > 0, `Missing shortTitle for ${article.slug}`);
    assert.ok(article.navIndex && article.navIndex.trim().length > 0, `Missing navIndex for ${article.slug}`);
  }

  // 3. Sequential prev/next navigation across articles
  const firstSales = getAdjacentTradeGuideArticles('sales', 'chat-sop-overview');
  assert.equal(firstSales.prev, null);
  assert.equal(firstSales.next?.slug, 'step-1-research-icebreak');

  const midSales = getAdjacentTradeGuideArticles('sales', 'step-4-value-quote-terms');
  assert.equal(midSales.prev?.slug, 'step-3-verify-sample');
  assert.equal(midSales.next?.slug, 'step-5-bargain-objections');

  const lastSales = getAdjacentTradeGuideArticles('sales', 'prospecting-cold-calling');
  assert.equal(lastSales.prev?.slug, 'prospecting-opener-three-touches');
  assert.equal(lastSales.next, null);

  // 4. 8-step interactive roadmap steps match real sales SOP articles
  assert.equal(SALES_SOP_ROADMAP_STEPS.length, 8);
  assert.deepEqual(
    SALES_SOP_ROADMAP_STEPS.map(s => s.step),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  for (const step of SALES_SOP_ROADMAP_STEPS) {
    const resolved = resolveTradeGuideArticle('sales', step.slug);
    assert.equal(resolved?.slug, step.slug, `Roadmap step ${step.step} slug must resolve cleanly`);
  }

  // 5. All 12 internal /trade-guide/sales/... routes in chat-sop-overview.md parse as internal links and resolve
  const overviewRaw = readFileSync('src/trade-guide/content/sales/chat-sop-overview.md', 'utf8');
  const overviewDoc = parseTradeGuideMarkdown(overviewRaw);
  const internalRoutes = new Set<string>();
  const collectLinks = (nodes: ReturnType<typeof parseInlineMarkdown>) => {
    for (const n of nodes) {
      if (n.type === 'link' && !n.external && n.href.startsWith('/trade-guide/')) {
        internalRoutes.add(n.href);
      } else if ('children' in n) {
        collectLinks(n.children);
      }
    }
  };
  for (const block of overviewDoc.blocks) {
    if (block.type === 'paragraph') collectLinks(block.children);
    if (block.type === 'table') {
      for (const row of block.rows) {
        for (const cell of row) collectLinks(cell);
      }
    }
  }
  assert.equal(internalRoutes.size, 12, 'chat-sop-overview.md must preserve all 12 internal routes');
  for (const href of internalRoutes) {
    const [, , sec, slug] = href.split('/');
    const route = resolveTradeGuideRoute(sec, slug);
    assert.equal(route.needsRedirect, false, `Internal route ${href} must resolve canonically`);
  }
});

test('remembered last TradeGuide article restores on bare /trade-guide while preserving explicit deep links', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };

  assert.equal(readLastTradeGuideArticle(mockStorage), null);
  saveLastTradeGuideArticle('intro', 'incoterms-guide', mockStorage);
  assert.equal(store.get(TRADE_GUIDE_LAST_ARTICLE_KEY), 'intro/incoterms-guide');
  const remembered = readLastTradeGuideArticle(mockStorage);
  assert.deepEqual(remembered, {section: 'intro', slug: 'incoterms-guide'});

  // Bare /trade-guide restores remembered article
  const restored = resolveTradeGuideRoute(undefined, undefined, remembered);
  assert.equal(restored.sectionId, 'intro');
  assert.equal(restored.article?.slug, 'incoterms-guide');
  assert.equal(restored.canonicalPath, '/trade-guide/intro/incoterms-guide');
  assert.equal(restored.needsRedirect, true);

  // Explicit section route ignores remembered article
  const explicit = resolveTradeGuideRoute('workflow', undefined, remembered);
  assert.equal(explicit.sectionId, 'workflow');
  assert.equal(explicit.article?.slug, 'deal-lifecycle');
  assert.equal(explicit.canonicalPath, '/trade-guide/workflow/deal-lifecycle');

  // Corrupted/invalid storage entries safely return null
  store.set(TRADE_GUIDE_LAST_ARTICLE_KEY, 'unknown/does-not-exist');
  assert.equal(readLastTradeGuideArticle(mockStorage), null);
  const throwingStorage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  };
  assert.equal(readLastTradeGuideArticle(throwingStorage), null);
  assert.doesNotThrow(() => saveLastTradeGuideArticle('sales', 'chat-sop-overview', throwingStorage));
});
