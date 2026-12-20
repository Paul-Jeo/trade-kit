import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {type DocType} from '../src/domain.ts';
import {seed} from '../src/seed.fixture.ts';
import {upgradeCompanyWorkspace} from '../src/companies.ts';
import {copyCompanyTemplate, presetCompanyTemplates} from '../src/company-templates.ts';
import {createOrder} from '../src/documents.ts';
import {translationFields, type Localization, type TranslationLanguage} from '../src/localization.ts';
import {buildRenderInput} from './render-input.ts';
import {currentRenderer, pdfText, python, render} from '../tests/freeze/helpers.ts';

function order() {
  const data = upgradeCompanyWorkspace(seed());
  const q = createOrder(data.templates[0], data);
  q.customer = 'Example Buyer';
  Object.assign(q.company, {nameEn:'Example Seller', addressEn:'1 Industry Road'});
  Object.assign(q.schemes[0].products[0], {name:'Test bottle', model:'B-01', spec:'500 ml', quantity:'100', price:'2'});
  return q;
}
function localization(q: ReturnType<typeof order>, language: TranslationLanguage): Localization {
  return {id:'test', quoteId:q.id, revision:q.revision, version:1, status:'succeeded', language, model:'test',
    entries: translationFields(q, language).map(f => ({...f, text:f.fixed ?? f.source, origin:'manual'}))};
}
function renderPdf(dir: string, q: ReturnType<typeof order>, doc: DocType, language?: TranslationLanguage, name: string = language ?? 'zh') {
  render(currentRenderer, buildRenderInput(q, 'formal', language ? localization(q, language) : undefined, doc), dir, name);
  return join(dir,name,'quote.pdf');
}
const normalized = (path: string) => pdfText(path).join(' ').replace(/\s+/g, '').toLocaleLowerCase();

test('the formal template renders landscape A4, compact margins and larger text', () => {
  const dir = mkdtempSync(join(tmpdir(),'template-paper-'));
  try {
    const q = order();
    const portrait = renderPdf(dir,q,'proforma',undefined,'portrait');
    q.companyTemplate!.paper = 'landscape';
    q.companyTemplate!.layoutOptions = {fontSize:'large',margin:'compact'};
    const landscape = renderPdf(dir,q,'proforma',undefined,'landscape');
    const inspect = (file: string) => JSON.parse(execFileSync(python,['-c',`
import json, sys
from pypdf import PdfReader
p = PdfReader(sys.argv[1]).pages[0]
runs = []
p.extract_text(visitor_text=lambda text, cm, tm, font, size: runs.append((text, cm[4]+tm[4], size)) if text.strip() else None)
print(json.dumps([float(p.mediabox.width), float(p.mediabox.height), min(t[1] for t in runs), max(t[2] for t in runs)]))
`,file],{encoding:'utf8'})) as number[];
    const [oldW,oldH,oldX,oldFont] = inspect(portrait);
    const [width,height,x,font] = inspect(landscape);
    assert.equal(width,oldH);
    assert.equal(height,oldW);
    assert.ok(width > height);
    assert.ok(x < oldX, 'compact margins move the content towards the page edge');
    assert.ok(font > oldFont, 'the font sizes written into the PDF increase');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('a custom title and built-in column’s new name print in Chinese, Vietnamese, English and German', () => {
  const dir = mkdtempSync(join(tmpdir(),'template-labels-'));
  try {
    const q = order(), t = q.companyTemplate!;
    t.docs.proforma.title = '预付款清单';
    t.docs.proforma.columns.find(c => c.key === 'spec')!.label = '参数';
    t.labels = {
      '预付款清单':{vi:{text:'Bảng trả trước',manual:false},en:{text:'Advance invoice',manual:true},de:{text:'Vorausrechnung',manual:false}},
      '参数':{vi:{text:'Thông số',manual:false},en:{text:'Parameters',manual:true},de:{text:'Kenngrößen',manual:false}},
    };
    for (const [language, title, column] of [
      [undefined,'预付款清单','参数'],['vi','bảngtrảtrước','thôngsố'],['en','advanceinvoice','parameters'],['de','vorausrechnung','kenngrößen'],
    ] as const) {
      const text = normalized(renderPdf(dir,q,'proforma',language));
      assert.ok(text.includes(title), `${language ?? 'zh'} title`);
      assert.ok(text.includes(column), `${language ?? 'zh'} column`);
      assert.ok(!text.includes('规格与配件'));
    }
    delete t.labels['预付款清单'].en;
    delete t.labels['参数'].en;
    const fallback = normalized(renderPdf(dir,q,'proforma','en','fallback'));
    assert.ok(fallback.includes('proformainvoice'));
    assert.ok(fallback.includes('specification'));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('packing columns can be hidden, renamed and reordered in both layouts', () => {
  const dir = mkdtempSync(join(tmpdir(),'template-packing-'));
  try {
    const q = order();
    const columns = [{key:'quantity',label:'清点数量',visible:true},{key:'name',label:'待装货品',visible:true},{key:'model',label:'不打印型号',visible:false}];
    const [formal, classic] = presetCompanyTemplates().map(t => copyCompanyTemplate(t,q.companyId!,t.name));
    for (const template of [formal,classic]) {
      template.docs.packing.columns = columns;
      q.doc!.templates = {packing:template};
      const text = normalized(renderPdf(dir,q,'packing',undefined,template.layout));
      assert.ok(text.includes('清点数量') && text.includes('待装货品'));
      assert.ok(text.indexOf('清点数量') < text.indexOf('待装货品'));
      assert.ok(!text.includes('不打印型号') && !text.includes('b-01'));
      assert.ok(text.includes('testbottle'));
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
