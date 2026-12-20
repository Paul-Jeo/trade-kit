import assert from 'node:assert/strict';
import test from 'node:test';
import {DEFAULT_KB_PRICING_CONFIG, kbAssetPathKey, normalizeKbAssetPath} from '../kb-types.ts';
import {computeQuotePreviewUsd, deleteKbEntry, discardKbImport} from './kb-client.ts';
import {
  MAX_BINARY_UPLOAD_BYTES,
  MAX_TEXT_CHARS,
  buildImportPayloads,
  classifyFilePath,
  computeBytesSha256,
  detectForbiddenReason,
  detectSkipReason,
  formatFileSize,
  normalizeRelativePath,
  scanFileList,
  truncateTextContent,
  type FileLike,
} from './kb-folder-scanner.ts';

function mockFile(
  name: string,
  content: string | Uint8Array,
  options: {size?: number; type?: string; relativePath?: string; failFullRead?: boolean} = {},
): {file: FileLike; relativePath?: string} {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const declaredSize = options.size ?? bytes.byteLength;
  const file: FileLike = {
    name,
    size: declaredSize,
    type: options.type ?? '',
    webkitRelativePath: options.relativePath,
    async text() {
      if (options.failFullRead) throw new Error('Should not read full oversized file');
      return new TextDecoder().decode(bytes);
    },
    async arrayBuffer() {
      if (options.failFullRead) throw new Error('Should not read full oversized file');
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return copy.buffer;
    },
    slice(start = 0, end = bytes.byteLength) {
      const clampedStart = Math.max(0, Math.min(start, bytes.byteLength));
      const clampedEnd = Math.max(clampedStart, Math.min(end, bytes.byteLength));
      const sub = bytes.subarray(clampedStart, clampedEnd);
      return mockFile(name, sub, {type: options.type}).file;
    },
  };
  return {file, relativePath: options.relativePath};
}

test('normalizeRelativePath cleans slashes and falls back to filename', () => {
  assert.equal(normalizeRelativePath('资料\\报价\\2026报价.xlsx', '2026报价.xlsx'), '资料/报价/2026报价.xlsx');
  assert.equal(normalizeRelativePath('./docs//rules.md', 'rules.md'), 'docs/rules.md');
  assert.equal(normalizeRelativePath('', 'solo.csv'), 'solo.csv');
});

test('classifyFilePath classifies tables, documents, assets, and skipped paths accurately', () => {
  assert.equal(classifyFilePath('报价单/2026光伏报价.xlsx', 42_000).kind, 'table');
  assert.equal(classifyFilePath('报价单/price.csv', 1_200).kind, 'table');
  assert.equal(classifyFilePath('报价单/quotes.tsv', 900).kind, 'table');

  assert.equal(classifyFilePath('业务规则/报价红线.md', 4_500).kind, 'document');
  assert.equal(classifyFilePath('FAQ/客户常见问答.docx', 24_000).kind, 'document');
  assert.equal(classifyFilePath('市场说明/越南政策.pdf', 180_000).kind, 'document');

  const img = classifyFilePath('外发素材/产品实拍.jpg', 800_000);
  assert.equal(img.kind, 'asset');
  assert.equal(img.assetOnly, true);
  assert.equal(img.oversized, false);

  const video = classifyFilePath('外发素材/工厂航拍.mp4', 45 * 1024 * 1024);
  assert.equal(video.kind, 'asset');
  assert.equal(video.assetOnly, true);
  assert.equal(video.oversized, true);
  assert.ok(video.truncatedWarning);
});

test('detectSkipReason skips git, node_modules, zip archives, historical chat archives, temp and empty files', () => {
  assert.ok(detectSkipReason('repo/.git/config', 200));
  assert.ok(detectSkipReason('project/node_modules/pkg/index.js', 500));
  assert.ok(detectSkipReason('备份/2025全量资料.zip', 1024));
  assert.ok(detectSkipReason('知识库/历史群聊与归档/2024聊天记录.txt', 8000));
  assert.ok(detectSkipReason('知识库/归档/旧价目表.xlsx', 12000));
  assert.ok(detectSkipReason('报价单/~$临时锁定.xlsx', 400));
  assert.ok(detectSkipReason('资料/.DS_Store', 120));
  assert.ok(detectSkipReason('资料/空文档.md', 0));

  assert.equal(detectSkipReason('资料/当前报价/2026主推.xlsx', 15000), null);
});

test('detectForbiddenReason flags forbidden and internal-only paths while keeping them importable for asset guard', () => {
  assert.ok(detectForbiddenReason('素材/禁用/旧品牌宣传册.pdf'));
  assert.ok(detectForbiddenReason('内部资料/仅内部留档/成本底表.xlsx'));
  assert.ok(detectForbiddenReason('media/do_not_send/factory_cost.png'));
  assert.equal(detectForbiddenReason('外发素材/越南客户图册.pdf'), null);

  const forbiddenAsset = classifyFilePath('素材/禁用/仅内部留档_工厂报价截图.png', 250_000);
  assert.equal(forbiddenAsset.kind, 'asset');
  assert.equal(forbiddenAsset.forbidden, true);
  assert.ok(forbiddenAsset.forbiddenReason);
});

test('scanFileList deduplicates paths, deselects skipped items, and prioritizes forbidden warnings', () => {
  const candidates = scanFileList([
    mockFile('readme.md', '# rules', {relativePath: 'kb/rules/readme.md'}),
    mockFile('readme.md', '# duplicate', {relativePath: 'kb/rules/readme.md'}),
    mockFile('backup.zip', 'zipdata', {relativePath: 'kb/backup.zip'}),
    mockFile('old.txt', 'chat log', {relativePath: 'kb/历史群聊与归档/old.txt'}),
    mockFile('secret.png', 'pngbytes', {relativePath: 'kb/禁用/secret.png'}),
    mockFile('price.csv', 'brand,model\nA,M1', {relativePath: 'kb/price.csv'}),
  ]);

  assert.equal(candidates.length, 5);
  assert.equal(candidates[0].relativePath, 'kb/禁用/secret.png');
  assert.equal(candidates[0].forbidden, true);
  assert.equal(candidates[0].selected, true);

  const byPath = new Map(candidates.map(c => [c.relativePath, c]));
  assert.equal(byPath.get('kb/price.csv')?.kind, 'table');
  assert.equal(byPath.get('kb/price.csv')?.selected, true);
  assert.equal(byPath.get('kb/rules/readme.md')?.kind, 'document');
  assert.equal(byPath.get('kb/backup.zip')?.kind, 'skipped');
  assert.equal(byPath.get('kb/backup.zip')?.selected, false);
  assert.equal(byPath.get('kb/历史群聊与归档/old.txt')?.kind, 'skipped');
  assert.equal(byPath.get('kb/历史群聊与归档/old.txt')?.selected, false);
});

test('buildImportPayloads hashes files, truncates large text, and sends assetOnly for >10 MiB media without reading whole binary', async () => {
  const hugeText = '规'.repeat(MAX_TEXT_CHARS + 500);
  const {text: truncated, truncated: wasTruncated} = truncateTextContent(hugeText);
  assert.equal(wasTruncated, true);
  assert.equal(truncated.length, MAX_TEXT_CHARS);

  const candidates = scanFileList([
    mockFile('rules.md', hugeText, {relativePath: 'kb/rules.md', type: 'text/markdown'}),
    mockFile('quotes.xlsx', new Uint8Array([80, 75, 3, 4]), {
      relativePath: 'kb/quotes.xlsx',
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    mockFile('promo.mp4', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), {
      relativePath: 'kb/素材/promo.mp4',
      size: MAX_BINARY_UPLOAD_BYTES + 2 * 1024 * 1024,
      type: 'video/mp4',
      failFullRead: true,
    }),
    mockFile('oversized.pdf', new Uint8Array([37, 80, 68, 70]), {
      relativePath: 'kb/文档/oversized.pdf',
      size: MAX_BINARY_UPLOAD_BYTES + 1024,
      type: 'application/pdf',
      failFullRead: true,
    }),
    mockFile('ignored.zip', 'zip', {relativePath: 'kb/ignored.zip'}),
  ]);

  const progressSteps: Array<[number, number]> = [];
  const payloads = await buildImportPayloads(candidates, (done, total) => progressSteps.push([done, total]));

  assert.equal(payloads.length, 4);
  assert.deepEqual(progressSteps, [
    [1, 4],
    [2, 4],
    [3, 4],
    [4, 4],
  ]);

  const byPath = new Map(payloads.map(p => [p.relativePath, p]));

  const md = byPath.get('kb/rules.md')!;
  assert.equal(md.textContent?.length, MAX_TEXT_CHARS);
  assert.equal(md.base64Content, undefined);
  assert.equal(md.assetOnly, undefined);
  assert.match(md.sha256 ?? '', /^[0-9a-f]{64}$/);

  const xlsx = byPath.get('kb/quotes.xlsx')!;
  assert.equal(xlsx.base64Content, 'UEsDBA==');
  assert.equal(xlsx.sha256, await computeBytesSha256(new Uint8Array([80, 75, 3, 4])));

  const mp4 = byPath.get('kb/素材/promo.mp4')!;
  assert.equal(mp4.assetOnly, true);
  assert.equal(mp4.base64Content, undefined);
  assert.equal(mp4.textContent, undefined);
  assert.match(mp4.sha256 ?? '', /^[0-9a-f]{64}$/);

  const pdf = byPath.get('kb/文档/oversized.pdf')!;
  assert.equal(pdf.assetOnly, true);
  assert.equal(pdf.base64Content, undefined);
  assert.match(pdf.sha256 ?? '', /^[0-9a-f]{64}$/);
});

test('formatFileSize formats bytes cleanly across units', () => {
  assert.equal(formatFileSize(0), '0 B');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(15 * 1024 * 1024), '15 MB');
});

test('computeQuotePreviewUsd calculates markup, direct_fx, category override, and fixed_usd precisely', () => {
  const pricing = {
    ...DEFAULT_KB_PRICING_CONFIG,
    fxRate: 6.7,
    defaultMarkupRate: 0.015,
    decimalPlaces: 3,
    directFxCategories: ['支架'],
  };

  const markupRow = computeQuotePreviewUsd(
    {costPrice: 0.67, costCurrency: 'CNY', formulaMode: 'markup', category: '组件'},
    pricing,
  );
  assert.equal(markupRow.usd, 0.102);
  assert.equal(markupRow.formattedUsd, '$0.102');

  const directCategoryRow = computeQuotePreviewUsd(
    {costPrice: 67, costCurrency: 'CNY', formulaMode: 'markup', category: '光伏支架'},
    pricing,
  );
  assert.equal(directCategoryRow.usd, 10);
  assert.equal(directCategoryRow.formattedUsd, '$10.000');

  const fixedUsdRow = computeQuotePreviewUsd(
    {costPrice: 0.125, costCurrency: 'USD', formulaMode: 'fixed_usd'},
    pricing,
  );
  assert.equal(fixedUsdRow.usd, 0.125);
  assert.equal(fixedUsdRow.formattedUsd, '$0.125');

  const emptyRow = computeQuotePreviewUsd(
    {costPrice: null, costCurrency: 'CNY', formulaMode: 'markup'},
    pricing,
  );
  assert.equal(emptyRow.usd, null);
  assert.equal(emptyRow.formattedUsd, '—');
});

test('kb-client DELETE and discard POST always include application/json header for CSRF checkWrite', async t => {
  assert.equal(normalizeRelativePath('kb/../secret/a.md', 'a.md'), 'kb/secret/a.md');
  const calls: Array<{url: string; method?: string; headers?: Record<string, string>; body?: unknown}> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method,
      headers: init?.headers as Record<string, string> | undefined,
      body: init?.body,
    });
    return new Response(JSON.stringify({ok: true, run: {id: 'r1'}, company: {companyId: 'c1'}}), {
      status: 200,
      headers: {'Content-Type': 'application/json'},
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  await deleteKbEntry('c1', '00000000-0000-4000-8000-000000000001');
  await discardKbImport('00000000-0000-4000-8000-000000000002');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'DELETE');
  assert.equal(calls[0].headers?.['Content-Type'], 'application/json');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].headers?.['Content-Type'], 'application/json');
  assert.equal(calls[1].body, '{}');
});

test('B1/B4 regression: forbidden docs stay assetOnly and batch JSON stays under safe limit without 413', async () => {
  const bigChunk = new Uint8Array(2 * 1024 * 1024).fill(65);
  const candidates = scanFileList([
    mockFile('spec.pdf', new Uint8Array([37, 80, 68, 70]), {relativePath: 'kb/confidential/spec.pdf', type: 'application/pdf'}),
    mockFile('a.pdf', bigChunk, {relativePath: 'kb/docs/a.pdf', type: 'application/pdf'}),
    mockFile('b.pdf', bigChunk, {relativePath: 'kb/docs/b.pdf', type: 'application/pdf'}),
    mockFile('c.pdf', bigChunk, {relativePath: 'kb/docs/c.pdf', type: 'application/pdf'}),
  ]);
  const conf = candidates.find(c => c.relativePath === 'kb/confidential/spec.pdf')!;
  assert.equal(conf.forbidden, true);
  assert.equal(conf.assetOnly, true);

  const downgraded: string[] = [];
  const payloads = await buildImportPayloads(candidates, undefined, {
    maxBatchBytes: 5 * 1024 * 1024,
    onBatchDowngrade: paths => downgraded.push(...paths),
  });
  const totalBytes = new TextEncoder().encode(JSON.stringify({companyId: 'c1', files: payloads})).byteLength;
  assert.ok(totalBytes <= 5 * 1024 * 1024, `batch ${totalBytes} exceeded 5 MiB`);
  assert.ok(downgraded.length >= 2);
  const confPayload = payloads.find(p => p.relativePath === 'kb/confidential/spec.pdf')!;
  assert.equal(confPayload.assetOnly, true);
  assert.equal(confPayload.base64Content, undefined);
});

test('R2-B1/NIT1 regression: normalizeKbAssetPath preserves UNC roots and unifies relative/case variants', () => {
  assert.equal(normalizeKbAssetPath('\\\\fileserver\\catalog\\a.pdf'), '//fileserver/catalog/a.pdf');
  assert.equal(normalizeKbAssetPath('//fileserver/catalog//a.pdf'), '//fileserver/catalog/a.pdf');
  assert.equal(kbAssetPathKey('\\\\FileServer\\Catalog\\A.pdf'), '//fileserver/catalog/a.pdf');
  assert.notEqual(kbAssetPathKey('\\\\fileserver\\catalog\\a.pdf'), kbAssetPathKey('/fileserver/catalog/a.pdf'));
  assert.equal(normalizeKbAssetPath('/fileserver/catalog/a.pdf'), '/fileserver/catalog/a.pdf');
  assert.equal(kbAssetPathKey('./second.pdf'), kbAssetPathKey('second.pdf'));
  assert.equal(normalizeKbAssetPath('D:\\外发素材\\2026画册.pdf'), 'D:/外发素材/2026画册.pdf');
  assert.equal(normalizeKbAssetPath('///'), '');
  assert.equal(normalizeKbAssetPath('/'), '');
  assert.equal(normalizeKbAssetPath('./'), '');
});
