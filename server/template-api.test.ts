import {test} from 'node:test';
import assert from 'node:assert/strict';
import {presetCompanyTemplates} from '../src/company-templates.ts';
import {upgradeCompanyWorkspace} from '../src/companies.ts';
import {seed} from '../src/domain.ts';
import {translateTemplateLabels} from './template-labels-api.ts';
import {previewCompanyTemplate} from './template-preview-api.ts';
import {translationBudget} from './translation-budget.ts';
import {store} from './store.ts';
import {ApiError, validateData} from './validation.ts';

test('template labels batch by language and use the existing translation budget', async t => {
  const previous = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'unit-test';
  t.after(() => {if (previous === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = previous;});

  const budget = t.mock.method(translationBudget, 'reserve', async () => {});
  const request = t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const body = JSON.parse(options.body as string);
    assert.match(body.systemInstruction.parts[0].text, /英语/);
    const input = JSON.parse(body.contents[0].parts[0].text);
    assert.deepEqual(input.map((item: {text: string}) => item.text), ['参数', '清单']);
    return Response.json({candidates: [{finishReason: 'STOP', content: {parts: [{text: JSON.stringify([
      {id: '0', text: 'Parameters'}, {id: '1', text: 'List'},
    ])}]}}]});
  });
  const body = {language: 'en', texts: ['参数', '清单', '参数']};
  assert.deepEqual(await translateTemplateLabels(body), {items: [
    {text: '参数', translation: 'Parameters'}, {text: '清单', translation: 'List'},
  ]});
  assert.equal(budget.mock.callCount(), 1);
  assert.equal(request.mock.callCount(), 1);

  budget.mock.mockImplementationOnce(async () => {throw new ApiError(429, '今天的翻译次数用完了，明天恢复。');});
  await assert.rejects(translateTemplateLabels(body), {status: 429, message: /今天的翻译次数用完/});
  assert.equal(request.mock.callCount(), 1, 'do not send a translation after the budget is exhausted');

  await assert.rejects(translateTemplateLabels(body, undefined, async () => {throw new Error('internal detail');}),
    {status: 503, message: /还没翻译/});
  await assert.rejects(translateTemplateLabels({...body, language: 'zh'}), {status: 400});
});

test('example PDFs render directly without reading or writing workspace tables', async t => {
  const query = t.mock.method(store.pool, 'query', () => {throw new Error('unexpected SQL');});
  const migrate = t.mock.method(store, 'migrate', () => {throw new Error('unexpected migration');});
  for (const [template, docType, language] of [
    [presetCompanyTemplates()[0], 'proforma', 'en'], [presetCompanyTemplates()[1], 'contract', 'vi'],
  ] as const) {
    const pdf = await previewCompanyTemplate({template, docType, language}, new AbortController().signal);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  }
  assert.equal(query.mock.callCount(), 0);
  assert.equal(migrate.mock.callCount(), 0);
});

test('workspace rejects a manual template label with different numbers', () => {
  const data = upgradeCompanyWorkspace(seed());
  data.companyTemplates![0].labels = {'500 mL 容量': {en: {text: '750 mL Capacity', manual: true}}};
  assert.throws(() => validateData(data), {status: 400, message: '外文名称里的数字和中文不一样，请先改中文原文'});
  data.companyTemplates![0].labels['500 mL 容量'].en!.text = '500 mL Capacity';
  assert.equal(validateData(data), data);
});
