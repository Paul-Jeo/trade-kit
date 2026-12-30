import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {
  DEFAULT_TRADE_GUIDE_SECTION,
  TRADE_GUIDE_ARTICLES,
  TRADE_GUIDE_SECTIONS,
  getArticlesBySection,
  getTradeGuideSection,
  resolveTradeGuideArticle,
  resolveTradeGuideAssetUrlFromMap,
  resolveTradeGuideRoute,
  resolveTradeGuideSection,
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

test('manifest contract defines 4 exclusive sections, valid starter-demo sales doc, and real markdown file on disk', () => {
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

  // intro / workflow / marketing have planned roadmaps without filler articles
  for (const id of ['intro', 'workflow', 'marketing'] as const) {
    assert.equal(tradeGuideSectionHasArticles(id), false);
    assert.equal(getArticlesBySection(id).length, 0);
    assert.ok(getTradeGuideSection(id).roadmap.length >= 3);
    assert.equal(resolveTradeGuideArticle(id), null);
  }

  // sales mounts starter-demo playbook backed by real markdown & local diagram on disk
  assert.equal(tradeGuideSectionHasArticles('sales'), true);
  const salesArticles = getArticlesBySection('sales');
  assert.equal(salesArticles.length, 1);
  const starter = salesArticles[0];
  assert.equal(starter.source, 'starter-demo');
  assert.equal(tradeGuidePath('sales', starter.slug), `/trade-guide/sales/${starter.slug}`);
  assert.equal(resolveTradeGuideArticle('sales', starter.slug)?.slug, starter.slug);
  assert.equal(resolveTradeGuideArticle('sales', 'unknown-slug')?.slug, starter.slug);

  const mdPath = join('src/trade-guide', starter.contentFile);
  assert.equal(existsSync(mdPath), true, `Expected markdown file to exist: ${mdPath}`);
  const raw = readFileSync(mdPath, 'utf8');
  const parsed = parseTradeGuideMarkdown(raw);
  assert.ok(parsed.toc.length >= 7, 'Expected multi-level H2/H3 TOC entries');
  assert.ok(parsed.toc.some(item => item.level === 2));
  assert.ok(parsed.toc.some(item => item.level === 3));
  assert.equal(extractScriptBlocks(parsed).length, 4);
  assert.ok(parsed.blocks.some(block => block.type === 'table'));
  assert.ok(parsed.blocks.some(block => block.type === 'callout' && block.tone === 'info'));
  assert.ok(parsed.blocks.some(block => block.type === 'callout' && block.tone === 'warn'));
  assert.ok(parsed.blocks.some(block => block.type === 'figure' && block.src === './fb-funnel-diagram.svg'));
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
  const moqHits = searchTradeGuide(index, 'MOQ 500');
  assert.equal(moqHits.length, 1);
  assert.equal(moqHits[0].article.slug, 'facebook-chat-playbook');
  assert.match(moqHits[0].snippet, /MOQ|500/i);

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
  assert.equal(getArticlesBySection('SaLeS').length, 1);

  const resolved = resolveTradeGuideRoute('SaLeS');
  assert.equal(resolved.sectionId, 'sales');
  assert.equal(resolved.section.label, '外贸销售');
  assert.equal(resolved.article?.slug, 'facebook-chat-playbook');
  assert.equal(resolved.canonicalPath, '/trade-guide/sales/facebook-chat-playbook');
  assert.equal(resolved.needsRedirect, true);

  const canonical = resolveTradeGuideRoute('sales', 'facebook-chat-playbook');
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
