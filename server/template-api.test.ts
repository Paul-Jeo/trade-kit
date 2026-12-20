import '../tests/translation/unit-isolation.ts';
import {mockTranslationProxy} from '../tests/translation-budget/mock.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {presetCompanyTemplates} from '../src/company-templates.ts';
import {upgradeCompanyWorkspace} from '../src/companies.ts';
import {defaultProductColumns, type Extra} from '../src/domain.ts';
import {seed} from '../src/seed.fixture.ts';
import {createOrder} from '../src/documents.ts';
import {create, pickIntoOrder} from '../src/product-library.ts';
import {edit, upsert} from '../src/glossary.ts';
import {translateTemplateLabels} from './templates/labels-api.ts';
import {previewCompanyTemplate, previewCompanyTemplateRequest} from './templates/preview-api.ts';
import {validCustomTemplate} from './templates/validation.ts';
import {translationBudget} from './translation-budget.ts';
import {store} from './store.ts';
import {ApiError, validateData} from './validation.ts';
import {validateQuote} from './quote-validation.ts';
import {validateLayoutOptions} from './template-validation.ts';

test('template labels batch by language and use the existing translation budget', async t => {
  const previous = process.env.QUOTE_TRANSLATION_API_KEY;
  process.env.QUOTE_TRANSLATION_API_KEY = 'unit-test';
  t.after(() => {if (previous === undefined) delete process.env.QUOTE_TRANSLATION_API_KEY; else process.env.QUOTE_TRANSLATION_API_KEY = previous;});

  const budget = t.mock.method(translationBudget, 'reserve', async () => {});
  let requests = 0;
  await mockTranslationProxy(t, async (_url, options) => {
    requests++;
    const body = JSON.parse(options.body);
    assert.match(body.messages[0].content, /英语/);
    const input = JSON.parse(body.messages[1].content);
    assert.deepEqual(input.map((item: {text: string}) => item.text), ['参数', '清单']);
    return Response.json({choices: [{finish_reason: 'stop', message: {content: JSON.stringify({translations: [
      {id: '0', text: 'Parameters'}, {id: '1', text: 'List'},
    ]})}}]});
  });
  const body = {language: 'en', texts: ['参数', '清单', '参数']};
  assert.deepEqual(await translateTemplateLabels(body), {items: [
    {text: '参数', translation: 'Parameters'}, {text: '清单', translation: 'List'},
  ]});
  assert.equal(budget.mock.callCount(), 1);
  assert.equal(requests, 1);

  budget.mock.mockImplementationOnce(async () => {throw new ApiError(429, '今天的翻译次数用完了，明天恢复。');});
  await assert.rejects(translateTemplateLabels(body), {status: 429, message: /今天的翻译次数用完/});
  assert.equal(requests, 1, 'do not send a translation after the budget is exhausted');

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
  // Image preview format works for both standard formal and factory builtin templates
  for (const [template, docType, language] of [
    [presetCompanyTemplates()[0], 'quotation', 'zh'],
    [presetCompanyTemplates().find(item => item.id === 'preset-factory-grid')!, 'proforma', 'en'],
  ] as const) {
    const res = await previewCompanyTemplateRequest({template, docType, language, format: 'images'}, new AbortController().signal);
    assert.ok(!Buffer.isBuffer(res) && Array.isArray(res.pages) && res.pages.length >= 1);
    assert.match(res.pages[0].src, /^data:image\/png;base64,/);
    assert.ok(res.pages[0].width > 100 && res.pages[0].height > 100);
  }
  await assert.rejects(
    previewCompanyTemplateRequest({template: presetCompanyTemplates()[0], docType: 'quotation', language: 'zh', format: 'svg'}, new AbortController().signal),
    {status: 400},
  );
  assert.equal(validCustomTemplate({engine: 'html', sourceKind: 'builtin', builtinId: 'factory-grid', coverImageId: 'a'.repeat(64)}), true);
  assert.equal(validCustomTemplate({engine: 'html', sourceKind: 'builtin', builtinId: 'factory-grid', coverImageId: 'bad-id'}), false);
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

test('custom templates and previews reject unknown document types before trying to render', async () => {
  const template = presetCompanyTemplates().find(t => t.customTemplate)!;
  for (const docType of ['order', 'constructor', '__proto__', ['quotation'], null]) {
    assert.equal(validCustomTemplate({...template.customTemplate, docTypes: [docType]}), false);
    await assert.rejects(previewCompanyTemplateRequest({template, docType, language: 'zh'}, new AbortController().signal),
      {status: 400, message: '请选择这份单据可用的预览语言。'});
  }
});

test('saved columns, layout widths and printed columns keep their different legacy limits', () => {
  const data = seed(), quote = data.quotes[0], scheme = quote.schemes[0];
  const columns = defaultProductColumns.filter(c => c.key !== 'model');
  scheme.productColumns = [...columns, {key: 'custom-old key', label: 'Old', type: 'text'}];
  assert.equal(validateQuote(quote), quote);
  assert.doesNotThrow(() => validateLayoutOptions({columnWidths: {model: 0.25, 'custom-new': 8}}));
  for (const key of ['custom-old key', 'hs']) {
    assert.throws(() => validateLayoutOptions({columnWidths: {[key]: 1}}), {status: 400, message: '列宽字段无效'});
  }
  scheme.productColumns = columns.filter(c => c.key !== 'price');
  assert.equal(validateData(data), data);
  assert.throws(() => validateQuote(quote), {status: 400, message: '基础产品字段缺失'});
  scheme.productColumns.push({key: 'hs', label: 'HS'});
  assert.throws(() => validateQuote(quote), {status: 400, message: '产品字段无效'});
});

test('draft options can be incomplete, publishing checks all labels and printing checks the selected one first', () => {
  const data = seed(), quote = data.quotes[0];
  const field: Extra = {id: 'choice', label: '包装', type: 'select', value: 'box',
    options: [{code: 'box', label: '纸箱'}, {code: 'bag', label: ' '}]};
  data.templateDrafts = [{...data.templates[0], status: 'draft', fields: [field]}];
  quote.extras = [field];
  assert.equal(validateData(data), data);
  assert.equal(validateQuote(quote), quote);
  data.templates[0].fields = [field];
  assert.throws(() => validateData(data), {status: 400, message: '发布模板下拉选项或默认代码无效'});
  data.templates[0].fields = [];
  quote.schemes[0].productColumns = [];
  for (const code of ['bag', 'unknown']) {
    field.value = code;
    assert.equal(validateData(data), data);
    assert.throws(() => validateQuote(quote), {status: 400, message: '下拉字段选项代码无效或缺少显示名称'});
  }
});

function productLibraryWorkspace() {
  const data = upgradeCompanyWorkspace(seed());
  const library = create({
    name: '钻机', model: 'A1', unit: '台', price: '1500',
    images: Array.from({length: 51}, (_, i) => i.toString(16).padStart(64, '0')),
    params: Array.from({length: 200}, (_, i) => ({id: `p${i}`, name: '深度', value: '200m'})),
    variants: Array.from({length: 20}, (_, i) => ({id: `v${i}`, label: String(i), price: '1500'})),
  });
  const order = createOrder(data.templates[0], data);
  const [row] = pickIntoOrder(library);
  row.printImages = row.images!.slice(0, 3);
  order.schemes[0].products = [row];
  data.productLibrary = [library];
  data.quotes.push(order);
  return {data, library, row};
}

test('workspace and single order accept 51 image hashes with three print selections and optional legacy fields', () => {
  const old = upgradeCompanyWorkspace(seed());
  assert.equal(validateData(old), old);
  const {data} = productLibraryWorkspace();
  assert.equal(validateData(data), data);
  const order = data.quotes.at(-1)!;
  assert.equal(validateData({...old, quotes: [order]}, false).quotes[0], order);
});

test('workspace validates library, variant, order and picked snapshot limits and hashes', () => {
  const reject = (change: (fixture: ReturnType<typeof productLibraryWorkspace>) => void) => {
    const fixture = productLibraryWorkspace();
    change(fixture);
    assert.throws(() => validateData(fixture.data), {status: 400});
  };
  const param = {id: 'extra', name: 'extra', value: ''};
  reject(({library}) => library.params.push(param));
  reject(({library}) => library.variants!.push({id: 'extra', label: '', price: ''}));
  reject(({library}) => { library.variants![0].params = [param]; });
  reject(({library}) => { library.params[0].value = 'x'.repeat(30001); });
  reject(({library}) => { library.images[0] = 'a'.repeat(63); });
  reject(({row}) => row.params!.push(param));
  reject(({row}) => { row.images![0] = 'g'.repeat(64); });
  reject(({row}) => row.printImages!.push(row.images![3]));
  reject(({row}) => { row.printImages![0] = 'bad hash'; });
  reject(({row}) => { row.picked!.version = 0; });
  reject(({row}) => { row.picked!.snapshot.images[0] = 'bad hash'; });
  reject(({row}) => { Object.assign(row.block!, {extra: ''}); });
});

test('workspace accepts complete glossary history and rejects invalid glossary data', () => {
  let data = upsert(seed(), {source: '参数', language: 'en', text: 'Parameter', scope: 'term', origin: 'gemini'});
  for (let i = 0; i < 21; i++) data = edit(data, data.glossary![0].id, `Parameter ${String.fromCharCode(65 + i)}`);
  assert.equal(validateData(data).glossary![0].history.length, 21);
  const reject = (change: (draft: typeof data) => void) => {
    const draft = structuredClone(data);
    change(draft);
    assert.throws(() => validateData(draft), {status: 400});
  };
  reject(draft => { draft.glossaryRevision = -1; });
  reject(draft => { draft.glossary![0].scope = 'product'; });
  reject(draft => { draft.glossary![0].revision = 0; });
  reject(draft => { Object.assign(draft.glossary![0], {language: 'bad'}); });
  reject(draft => { Object.assign(draft.glossary![0].history[0], {origin: 'bad'}); });
  reject(draft => { Object.assign(draft.glossary![0].history[0], {extra: ''}); });
  reject(draft => { draft.glossary!.push({...draft.glossary![0], id: 'duplicate'}); });
});

test('workspace store preserves shared data on old saves and allows members to update it', async t => {
  const old = {...seed(), quotes: [], templates: []};
  let saved = old;
  let revision = 1;
  t.mock.method(store, 'migrate', async () => {});
  const client = {query: async (sql: string, values: unknown[]) => {
    if (sql.startsWith('SELECT revision,data')) return {rows: [{revision, data: saved}]};
    if (sql.startsWith('UPDATE workspace_state')) {
      revision = values[1] as number;
      saved = values[2] as typeof old;
    }
    return {rows: []};
  }};
  t.mock.method(store, 'transaction', async (fn: (c: typeof client) => Promise<unknown>) => fn(client));
  t.mock.method(store.pool, 'query', async () => ({rows: [{revision, data: saved}]}));
  assert.deepEqual(await store.save(1, old, 'member'), {revision: 2, data: old});
  const shared = upsert({...old, productLibrary: [productLibraryWorkspace().library]},
    {source: '参数', language: 'en', text: 'Parameter', scope: 'term', origin: 'manual'});
  assert.deepEqual(await store.save(2, shared, 'member'), {revision: 3, data: shared});
  assert.deepEqual(await store.save(3, old, 'member'), {revision: 4, data: shared});
  assert.deepEqual(await store.state(), {revision: 4, data: shared});
});
