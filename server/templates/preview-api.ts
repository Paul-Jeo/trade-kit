import {defineApi} from '../api-plugin.ts';
import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {customTemplateFor, docTypes} from '../../src/company-templates.ts';
import {layoutLanguages, newCompany} from '../../src/companies.ts';
import {companyDocumentLayout, docPrefixes, createOrder} from '../../src/documents.ts';
import {initialWorkspace, isDocType, type CompanyTemplate, type Language} from '../../src/domain.ts';
import {translationFields, type Localization} from '../../src/localization.ts';
import {buildRenderInput} from '../render-input.ts';
import {pdfRoot, runPdfRenderer} from '../render-service.ts';
import {templateGate, templatePost} from './api.ts';
import {ApiError} from '../api-error.ts';
import {validateData} from '../validation.ts';
import {buildCustomTemplateContext} from './context.ts';
import {renderCustomTemplate, runTemplateProgram, templatePython} from './engine.ts';
import {readTemplateXlsx} from '../asset-store.ts';
import {store, workspaceId} from '../store.ts';

const invalidTemplate = '请检查模板里的栏目名称、颜色和标志图片，再试一次。';
const failedPreview = '示例预览没有生成，请重试。';
const previewBank = {
  id: 'example-bank', name: '示例收款账号', disabled: false, beneficiary: 'Sample Trading Ltd.',
  account: '0000000000', bank: 'Example Bank', swift: 'EXAMPLE0', bankAddress: '1 Example Road',
};

const exampleProduct = () => readFile(new URL('../pdf/template-preview-product.png', import.meta.url))
  .then(content => 'data:image/png;base64,' + content.toString('base64'));

export async function sampleOrder(draft: CompanyTemplate) {
  const data = initialWorkspace();
  const profile = {...newCompany(), id: 'example', name: '示例贸易有限公司', address: '示例路 1 号',
    nameEn: 'Sample Trading Ltd.', addressEn: '1 Example Road', nameVi: 'Công ty Thương mại Mẫu',
    addressVi: 'Số 1 đường Mẫu', contact: '示例联系人', phone: '0000-0000', email: 'sales@example.invalid',
    defaultTemplateId: 'example-template', banks: [previewBank]};
  const template = {...draft, id: profile.defaultTemplateId, companyId: profile.id, name: '示例模板',
    disabled: false, bankId: draft.bankId ? previewBank.id : ''};
  try { validateData({...data, companies: [profile], companyTemplates: [template]}); }
  catch { throw new ApiError(400, invalidTemplate); }
  const q = createOrder(data.templates[0], {...data, companies: [profile], companyTemplates: [template]}, profile.id);
  q.customer = '示例采购有限公司';
  q.customerContact = '示例采购员';
  q.demo = true;
  q.date = '2026-01-15';
  for (const type of docTypes) {
    const doc = q.doc!.docs![type];
    doc.number = docPrefixes[type] + 'EXAMPLE';
    doc.date = q.date;
  }
  Object.assign(q.doc!, {
    buyerAddress: '示例大道 2 号', prepayment: q.doc!.prepayment || '50', inspectionDays: q.doc!.inspectionDays || '7',
    loadingPlace: '示例港', destination: '示例仓库', marks: 'EXAMPLE',
  });
  const fixed = {
    place: ['示例市', 'Thành phố Mẫu'],
    latePolicy: ['双方协商解决。', 'Hai bên giải quyết thông qua thương lượng.'],
    law: ['适用示例合同所列法律。', 'Áp dụng pháp luật nêu trong hợp đồng mẫu.'],
    forum: ['提交示例仲裁机构。', 'Đưa ra cơ quan trọng tài mẫu.'],
  } as const;
  q.doc!.knownVi = [];
  for (const key of ['place', 'latePolicy', 'law', 'forum'] as const) {
    const saved = template.contract[key];
    const zh = saved.zh.trim() || fixed[key][0];
    const vi = saved.zh.trim() ? saved.vi.trim() || zh : fixed[key][1];
    q.doc![key] = zh;
    q.doc!.knownVi.push({zh, vi});
  }
  const product = q.schemes[0].products[0];
  Object.assign(product, {name: '示例保温杯', spec: '不锈钢 · 500 mL', model: 'EX-500', hsCode: '961700',
    quantity: '120', unit: '个', price: '2.50', image: await exampleProduct()});
  if (template.docs.quotation.layout === 'paramSheet' || template.customTemplate)
    product.params = [{id: 'model', name: '型号', value: product.model}, {id: 'capacity', name: '容量', value: '500 mL'}];
  Object.assign(product.packing!, {perCarton: '12', length: '40', width: '30', height: '25',
    netPerCarton: '3', grossPerCarton: '4'});
  return q;
}

async function checkVisualPreview(file: string, context: ReturnType<typeof buildCustomTemplateContext>, signal: AbortSignal) {
  // Chrome may emit adjacent table cells without spaces. Use their positions to separate prices.
  const text = (await runTemplateProgram(templatePython, ['-c',
    'import pdfplumber, sys\nwith pdfplumber.open(sys.argv[1]) as pdf:\n    for page in pdf.pages: print(page.extract_text(x_tolerance=1))',
    file], signal)).normalize('NFKC');
  const compact = (value: string) => value.normalize('NFKC').replace(/\s/g, '');
  const present = (value: string) => compact(value) && compact(text).includes(compact(value));
  const numbers = new Set(text.match(/(?<![\d.])-?\d+(?:,\d{3})*(?:\.\d+)?(?![\d.])/g));
  const items = context.items.every(item => present(item.name) || present(item.model));
  const priced = context.items.every(item => numbers.has(item.price) && numbers.has(item.amount)) &&
    numbers.has(context.totals.total);
  const packed = context.items.every(item => Object.values({
    qty: item.quantity, cartons: item.packing.cartons, perCarton: item.packing.perCarton,
    netWeight: item.packing.netWeight, grossWeight: item.packing.grossWeight, volume: item.packing.volume,
  }).some(value => value && numbers.has(value)) || present(item.packing.packing ?? ''));
  if (!present(context.doc.title) || !items || (context.doc.isPacking ? !packed : !priced)) {
    throw new Error('预览缺少商品资料。');
  }
}

export async function renderTemplateExample(body: unknown, signal: AbortSignal, format: 'pdf' | 'images', verifyVisual = false) {
  const {template, docType, language} = (body ?? {}) as {template?: CompanyTemplate; docType?: unknown; language?: Language};
  if (!template || typeof template !== 'object' || !isDocType(docType) ||
    !language || !layoutLanguages(companyDocumentLayout(template, docType) === 'dongming' ? 'dongming' : 'formal').includes(language)) {
    throw new ApiError(400, '请选择这份单据可用的预览语言。');
  }
  const q = await sampleOrder(template);
  if (verifyVisual && docType !== 'packing') {
    const product = q.schemes[0].products[0];
    q.schemes[0].products.push({...product, id: 'example-second', name: '示例随行杯', model: 'EX-730', quantity: '35', price: '4.81'});
  }
  const target = docType === 'contract' ? 'vi' : language;
  const localization: Localization | undefined = target === 'zh' ? undefined : {
    id: 'example', quoteId: q.id, revision: q.revision, version: 1, status: 'succeeded', model: 'example', language: target,
    entries: translationFields(q, target).map(field => ({...field, text: field.fixed || field.source, origin: 'fixed'})),
  };
  const custom = customTemplateFor(template, docType);
  const input = buildRenderInput(q, template.layout, localization, docType, undefined, !!custom);
  const xlsx = custom?.xlsxAssetId ? await readTemplateXlsx(store.pool, workspaceId, custom.xlsxAssetId) : undefined;
  await mkdir(pdfRoot, {recursive: true});
  const dir = await mkdtemp(join(pdfRoot, 'template-preview-'));
  try {
    const file = join(dir, 'preview.pdf');
    const rendered = custom ? await renderCustomTemplate(input, docType, template, file, signal, '1.6', xlsx) : undefined;
    if (verifyVisual) await checkVisualPreview(file, buildCustomTemplateContext(input, docType, template), signal);
    if (format === 'images') {
      if (rendered) {
        return await Promise.all(rendered.pages.slice(0, 4).map(async page => ({
          width: page.width, height: page.height, src: 'data:image/png;base64,' + (await readFile(join(dir, page.file))).toString('base64'),
        })));
      }
      await runPdfRenderer(input, file, signal, '1');
      const pngMeta = JSON.parse(await runTemplateProgram(templatePython, [resolve('server/pdf/pdf_to_png.py'), file, '1.6'], signal)) as {
        pages: {file: string; width: number; height: number}[];
      };
      return await Promise.all(pngMeta.pages.slice(0, 4).map(async page => ({
        width: page.width, height: page.height, src: 'data:image/png;base64,' + (await readFile(join(dir, page.file))).toString('base64'),
      })));
    }
    if (!rendered) await runPdfRenderer(input, file, signal, '1');
    return await readFile(file);
  } finally { await rm(dir, {recursive: true, force: true}); }
}

export async function previewCompanyTemplate(body: unknown, signal: AbortSignal) {
  const pdf = await renderTemplateExample(body, signal, 'pdf');
  if (!Buffer.isBuffer(pdf)) throw new Error(failedPreview);
  return pdf;
}

export async function previewCompanyTemplateRequest(body: unknown, signal: AbortSignal) {
  const format = body && typeof body === 'object' ? (body as {format?: unknown}).format : undefined;
  if (format !== undefined && format !== 'pdf' && format !== 'images') {
    throw new ApiError(400, '请选择有效的预览格式。');
  }
  if (format === 'images') {
    const pages = await renderTemplateExample(body, signal, 'images');
    if (Buffer.isBuffer(pages)) throw new Error(failedPreview);
    return {pages};
  }
  return previewCompanyTemplate(body, signal);
}

export const templatePreviewMiddleware = () => templatePost('/api/template-preview', 16 * 1024 * 1024, failedPreview,
  previewCompanyTemplateRequest, {gate: templateGate});

export const templatePreviewApi = defineApi('template-preview-api', templatePreviewMiddleware);
