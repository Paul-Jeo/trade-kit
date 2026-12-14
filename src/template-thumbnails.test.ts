import test from 'node:test';
import assert from 'node:assert/strict';
import {copyCompanyTemplate, presetCompanyTemplates} from './company-templates.ts';
import {
  canUseStaticLightbox,
  fetchTemplatePreviewImages,
  fetchTemplatePreviewPdf,
  templateAccentApplicable,
  templateCoverUrl,
  templateDocSummary,
  templateKindLabel,
  templateLayoutControlsApplicable,
  templatePrimaryDoc,
} from './templates/thumbnails.ts';

test('template images survive a failed PDF download and both formats can retry', async t => {
  const template = presetCompanyTemplates()[0];
  const {signal} = new AbortController();
  const pages = [{width: 500, height: 700, src: 'sample'}];
  const replies = [
    Response.json({error: '模板资料不完整'}, {status: 400}), Response.json({pages}),
    new Response('', {status: 503}), new Response('sample PDF'), Response.json({pages: []}),
  ];
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/template-preview');
    assert.equal(init.signal, signal);
    const {format, language} = JSON.parse(String(init.body));
    calls.push(`${format}-${language}`);
    return replies.shift()!;
  });
  const images = () => fetchTemplatePreviewImages(template, 'quotation', 'zh', signal);
  const pdf = () => fetchTemplatePreviewPdf(template, 'quotation', 'zh', signal);
  await assert.rejects(images, /模板资料不完整/);
  assert.deepEqual(await images(), pages);
  await assert.rejects(pdf, /示例 PDF 没有生成/);
  assert.deepEqual(await images(), pages);
  assert.equal(await (await pdf()).text(), 'sample PDF');
  await assert.rejects(fetchTemplatePreviewImages(template, 'quotation', 'vi', signal), /示例预览没有生成/);
  assert.deepEqual(calls, ['images-zh', 'images-zh', 'pdf-zh', 'pdf-zh', 'images-vi']);
});

test('builtin presets resolve to static A4 thumbnails and high-res sheets', () => {
  const presets = presetCompanyTemplates();
  const grid = presets.find(t => t.id === 'preset-factory-grid')!;
  const pi = presets.find(t => t.id === 'preset-factory-pi')!;
  const spec = presets.find(t => t.id === 'preset-factory-spec')!;
  const formal = presets.find(t => t.id === 'preset-formal')!;
  const dongming = presets.find(t => t.id === 'preset-dongming')!;

  assert.equal(templateCoverUrl(grid, 'quotation', 'thumb'), '/templates/factory-grid-quotation.png');
  assert.equal(templateCoverUrl(grid, 'proforma', 'large'), '/templates/factory-grid-proforma-large.png');
  assert.equal(templateCoverUrl(pi, 'packing', 'thumb'), '/templates/factory-pi-packing.png');
  assert.equal(templateCoverUrl(spec, 'quotation', 'large'), '/templates/factory-spec-quotation-large.png');
  // Uncovered docType falls back to underlying layout static sample
  assert.equal(templateCoverUrl(spec, 'proforma', 'thumb'), '/templates/formal-proforma.png');
  assert.equal(templateCoverUrl(formal, 'commercial', 'large'), '/templates/formal-commercial-large.png');
  assert.equal(templateCoverUrl(dongming, 'contract', 'thumb'), '/templates/dongming-contract.png');

  assert.equal(canUseStaticLightbox(grid, 'proforma', 'zh'), true);
  assert.equal(canUseStaticLightbox(grid, 'proforma', 'en'), false);
  assert.equal(canUseStaticLightbox(dongming, 'quotation', 'vi'), true);
  assert.equal(canUseStaticLightbox(dongming, 'quotation', 'zh'), false);
});

test('imported template cover URLs, lightbox freshness and applicable controls', () => {
  const base = copyCompanyTemplate(presetCompanyTemplates()[0], 'company-1', '厂方 PI');
  const hash = 'a'.repeat(64);
  const xlsxTemplate = {
    ...base,
    revision: 1,
    customTemplate: {
      engine: 'xlsx' as const,
      sourceKind: 'imported-xlsx' as const,
      sourceFilename: 'factory-pi.xlsx',
      docTypes: ['proforma' as const],
      xlsxAssetId: 'b'.repeat(64),
      coverImageId: hash,
    },
  };

  assert.equal(templatePrimaryDoc(xlsxTemplate), 'proforma');
  assert.equal(templateKindLabel(xlsxTemplate), 'Excel 导入');
  assert.equal(templateDocSummary(xlsxTemplate), 'PI');
  assert.equal(templateCoverUrl(xlsxTemplate, 'proforma', 'thumb'), `/api/assets/${hash}/preview`);
  assert.equal(templateCoverUrl(xlsxTemplate, 'proforma', 'large'), `/api/assets/${hash}/original`);
  // Non-preset templates always fetch paginated live previews in the lightbox so multi-page templates show every page
  assert.equal(canUseStaticLightbox(xlsxTemplate, 'proforma', 'zh'), false);
  assert.equal(canUseStaticLightbox({...xlsxTemplate, revision: 2}, 'proforma', 'zh'), false);

  // Excel templates keep the main card accent clean, while preserving fallback doc controls in the collapsible section
  assert.equal(templateAccentApplicable(xlsxTemplate), false);
  assert.deepEqual(templateLayoutControlsApplicable(xlsxTemplate), {
    fallbackLayout: true,
    typography: true,
    typographyFallbackOnly: true,
    fallbackAccent: true,
    paper: true,
    bilingual: false,
    columns: false,
  });

  // Imported HTML template without coverImageId returns undefined so card lazy-fetches
  const legacyHtml = {
    ...base,
    customTemplate: {
      engine: 'html' as const,
      sourceKind: 'imported-pdf' as const,
      docTypes: ['quotation' as const],
      html: '<div>{{doc.title}}</div>',
    },
  };
  assert.equal(templateCoverUrl(legacyHtml, 'quotation', 'thumb'), undefined);
  assert.equal(templateAccentApplicable(legacyHtml), true);
  assert.deepEqual(templateLayoutControlsApplicable(legacyHtml), {
    fallbackLayout: true,
    typography: true,
    typographyFallbackOnly: false,
    fallbackAccent: false,
    paper: true,
    bilingual: true,
    columns: false,
  });
});
