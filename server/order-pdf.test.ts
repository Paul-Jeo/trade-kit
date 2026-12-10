import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir, homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {seed, orderProductColumns, defaultProductColumns, addProductColumn, setProductField, quoteErrors} from '../src/domain.ts';
import {createOrder, documentView, docTypes, orderLayout} from '../src/documents.ts';
import {translationFields, type Localization} from '../src/localization.ts';
import {validateQuote} from './quote-validation.ts';
import {validateData} from './validation.ts';
import {buildRenderInput} from './render-input.ts';

function fixture() {
  const data = seed(), q = createOrder(data.templates[0], data);
  q.customer = 'Buyer';
  Object.assign(q.doc!, {place: '邢台', latePolicy: '按约定处理', law: '中国法律', forum: '仲裁机构', prepayment: '30', inspectionDays: '7'});
  const s = q.schemes[0];
  s.productColumns = structuredClone(orderProductColumns);
  Object.assign(s.products[0], {name: '玻璃瓶', quantity: '100', price: '1.50', hsCode: '7013370000'});
  const column = addProductColumn(s, '颜色', 'select', [{code: 'clear', label: '透明'}]);
  setProductField(s.products[0], column, 'clear');
  return {data, q, column};
}
function translated(q: ReturnType<typeof fixture>['q']): Localization {
  return {id: 'test', quoteId: q.id, revision: q.revision, version: 1, status: 'succeeded', model: 'test', entries: translationFields(q).map(f => ({...f, text: f.fixed ?? (f.source === '颜色' ? 'Color' : f.source === '透明' ? 'Clear' : f.source), origin: 'manual'}))};
}

test('PDF request validates the order and all five views with default columns including hs and a custom column', () => {
  const {q, column} = fixture();
  q.companyTemplate!.labels = {'颜色': {vi: {text: 'Màu sắc', manual: true}}};
  const before = structuredClone(q), localization = translated(q);
  assert.ok(q.schemes[0].productColumns!.some(c => c.key === 'hs'));
  // Match /api/pdf: validate the stored order, then business-check each derived view.
  assert.equal(validateQuote(q), q);
  for (const view of docTypes) {
    assert.deepEqual(quoteErrors(documentView(q, view)), [], view);
    for (const language of ['zh', 'vi']) {
      const input = buildRenderInput(q, 'formal', language === 'vi' || view === 'contract' ? localization : undefined, view);
      const encoded = JSON.parse(JSON.stringify(input));
      assert.equal(encoded.docType, view);
      assert.deepEqual(encoded.schemes[0].productColumns.map((c: {key: string}) => c.key), [...orderProductColumns.map(c => c.key), column.key]);
      if (view !== 'contract') {
        assert.equal(encoded.schemes[0].products[0].hsCode, '7013370000');
        assert.equal(encoded.schemes[0].products[0].extras[0].value, 'clear');
        if (language === 'vi') {
          assert.equal(encoded.schemes[0].productColumns.at(-1).label, '颜色');
          assert.equal(encoded._labels['颜色'].vi.text, 'Màu sắc');
          assert.equal(encoded.schemes[0].products[0].extras[0].options[0].label, 'Clear');
        }
      }
      if (view === 'packing') assert.ok(encoded._packing);
      if (view === 'contract') assert.equal(encoded._vi.docType, 'contract');
    }
  }
  assert.deepEqual(q, before);
  assert.ok(!translationFields(q).some(f => f.path.includes('hsCode')));
});

test('saving and PDF validation agree on builtins, reject unknown keys and keep hs exclusive to orders', () => {
  const {data, q} = fixture();
  const checkBoth = (quote: typeof q, valid: boolean) => {
    for (const run of [() => validateQuote(quote), () => validateData({...data, quotes: [quote]})]) {
      if (valid) assert.doesNotThrow(run); else assert.throws(run, /产品字段无效/);
    }
  };
  checkBoth(q, true);
  const legacy = seed().quotes[0]; legacy.schemes[0].productColumns = structuredClone(defaultProductColumns);
  checkBoth(legacy, true);
  legacy.schemes[0].productColumns.push({key: 'hs', label: 'HS 编码'}); checkBoth(legacy, false);
  for (const column of [{key: 'unknown', label: '未知'}, {key: 'custom-no-type', label: '无类型'}, {key: 'name', label: '冒充内置', type: 'text' as const}]) {
    const invalid = structuredClone(q);
    invalid.schemes[0].productColumns = invalid.schemes[0].productColumns!.filter(c => c.key !== column.key);
    invalid.schemes[0].productColumns.push(column); checkBoth(invalid, false);
  }
});

test('formal quotation options reach the PDF input from a saved order', () => {
  const {data} = fixture();
  data.company.whatsapp = '+1 202 555 0100';
  const q = createOrder(data.templates[0], data);
  q.schemes[0].hideTotal = true;
  const saved = validateData({...data, quotes: [q]}).quotes[0];
  const input = buildRenderInput(validateQuote(saved), 'formal', undefined, 'quotation');
  assert.equal(input.company.whatsapp, data.company.whatsapp);
  assert.equal(input.schemes[0].hideTotal, true);
  assert.throws(() => validateQuote({...q, company: {...q.company, whatsapp: 123}}), {status: 400});
  assert.throws(() => validateQuote({...q, schemes: [{...q.schemes[0], hideTotal: 'true'}]}), {status: 400});
});

test('all five validated order views produce real PDFs without a database', () => {
  const {q} = fixture();
  delete q.companyTemplate;
  const localization = translated(q);
  validateQuote(q);
  const dir = mkdtempSync(join(tmpdir(), 'order-pdf-'));
  try {
    for (const layout of ['formal', 'dongming'] as const) for (const view of docTypes) {
      assert.deepEqual(quoteErrors(documentView(q, view)), []);
      const input = buildRenderInput(q, layout, view === 'contract' ? localization : undefined, view);
      const dest = join(dir, layout, view, 'quote.pdf');
      const result = spawnSync(process.env.QUOTE_PYTHON || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3'), [resolve('server/pdf/render.py'), dest], {input: JSON.stringify(input), encoding: 'utf8', timeout: 60000});
      assert.equal(result.status, 0, `${view}: ${result.error ?? result.stderr}`);
      assert.ok(JSON.parse(result.stdout).pageCount > 0, view);
      assert.equal(readFileSync(dest).subarray(0, 5).toString(), '%PDF-', view);
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});


test('global layout overrides stored formal layout for every order saved before company profiles',()=>{
 const {data,q}=fixture();delete q.companyId;delete q.companyTemplate;q.template.layout='formal';
 for(const layout of ['formal','dongming'] as const) {
  const settings={...data.documentSettings!,layout};
  for(const view of docTypes)assert.equal(buildRenderInput(q,orderLayout(q,settings),view==='contract'?translated(q):undefined,view).template.layout,layout);
 }
 assert.equal(q.template.layout,'formal');
});

test('quote-only rows affect quotation render input but leave PI, CI, packing and contract unchanged',()=>{
 const {q}=fixture();
 q.schemes[0].products.push({...structuredClone(q.schemes[0].products[0]),id:'quote-only',quoteOnly:true,quantity:'500',price:'0.90'});
 for(const layout of ['formal','dongming'] as const) {
  for(const view of ['proforma','commercial','packing','contract'] as const) {
   const before=buildRenderInput(q,layout,undefined,view);
   const changed=structuredClone(q);changed.schemes[0].products[1].quantity='10000';changed.schemes[0].products[1].price='9';
   assert.deepEqual(buildRenderInput(changed,layout,undefined,view),before);
  }
  assert.equal(buildRenderInput(q,layout,undefined,'quotation').schemes[0].products.length,2);
 }
 q.schemes[0].products[0].quoteOnly=true;
 const quotation=buildRenderInput(q,'formal',undefined,'quotation');
 assert.deepEqual(quoteErrors(quotation),[]);assert.equal(quotation.schemes[0].products.length,2);
});

test('orders of a newly added company render with the mainland registration label in both layouts',async()=>{
 const {upgradeCompanies,newCompany,saveCompany}=await import('../src/companies.ts');
 const base=fixture();const data=saveCompany(upgradeCompanies(base.data),{...newCompany(),id:'company-new',name:'虚构机械有限公司',registration:'EX-REG-001'});
 const q=createOrder(data.templates[0],data,'company-new');q.customer='Buyer';Object.assign(q.schemes[0].products[0],{name:'液压接头',quantity:'10',price:'2'});
 validateQuote(q);
 const dir=mkdtempSync(join(tmpdir(),'order-company-'));
 try{
  for(const layout of ['formal','dongming'] as const)for(const view of ['quotation','proforma'] as const){
   const dest=join(dir,layout,view,'quote.pdf');
   const result=spawnSync(process.env.QUOTE_PYTHON||join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3'),[resolve('server/pdf/render.py'),dest],{input:JSON.stringify(buildRenderInput(q,layout,undefined,view)),encoding:'utf8',timeout:60000});
   assert.equal(result.status,0,`${layout} ${view}: ${result.stderr}`);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('workspace validates company template ownership, defaults, document columns, and order snapshots', async () => {
  const {upgradeCompanyWorkspace} = await import('../src/companies.ts');
  const data = upgradeCompanyWorkspace(seed());
  const [company] = data.companies!;
  const q = createOrder(data.templates[0], data, company.id);
  data.quotes.push(q);
  const [template] = data.companyTemplates!;
  q.doc!.templates = {packing: structuredClone(template)};
  q.doc!.title = '测试单据';
  q.doc!.packingColumns = [{key:'name', label:'品名', visible:true}];
  assert.doesNotThrow(() => validateData(data));
  assert.doesNotThrow(() => validateQuote(q));
  const rejects = (change: (d: typeof data) => void, reason: RegExp) => {
    const invalid = structuredClone(data); change(invalid);
    assert.throws(() => validateData(invalid), reason);
  };
  rejects(d => { d.companyTemplates![0].companyId = 'unknown'; }, /所属的公司不存在/);
  rejects(d => { d.companyTemplates![0].name = ' '; }, /填写模板名称/);
  rejects(d => { d.companyTemplates!.push({...template, id: 'duplicate-name'}); }, /同名/);
  rejects(d => { d.companyTemplates![0].id = 'preset-formal'; }, /只能复制/);
  rejects(d => { d.companyTemplates![0].disabled = true; }, /先换/);
  rejects(d => { d.companies![0].defaultTemplateId = 'unknown'; }, /默认模板/);
  rejects(d => { d.companyTemplates![0].bankId = 'unknown'; }, /本公司的收款账号/);
  rejects(d => { Object.assign(d.companyTemplates![0], {layout:'dongming', language:'en'}); }, /只有中文和越南文/);
  rejects(d => { Reflect.deleteProperty(d.companyTemplates![0].docs, 'contract'); }, /对象格式/);
  rejects(d => { d.companyTemplates![0].docs.packing.columns[0].key = 'price'; }, /单据栏目/);
  rejects(d => { d.quotes.at(-1)!.companyTemplate!.revision = 0; }, /修订/);
  rejects(d => { d.quotes.at(-1)!.doc!.templates!.packing!.companyId = 'other'; }, /不属于订单的公司/);
  assert.doesNotThrow(() => validateData({
    ...data, companyTemplates: undefined, companies: undefined, quotes: seed().quotes,
  }), 'previous workspaces still save');
});
