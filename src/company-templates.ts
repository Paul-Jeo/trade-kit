import {docTypeNames, dongmingLanguages, orderProductColumns, uid, validCustomColumnKey, type CompanyDefaults, type CompanyProfile, type CompanyTemplate, type ContractDefaults, type Data, type DocTemplate, type DocType} from './domain.ts';

export const docTypes = Object.keys(docTypeNames) as DocType[];
export const nonContractDocTypes = docTypes.filter(type => type !== 'contract');
const fixed = () => ({zh: '', vi: ''});
export const emptyContractDefaults = (): ContractDefaults => ({place: fixed(), latePolicy: fixed(), law: fixed(), forum: fixed(), prepayment: '', inspectionDays: ''});
export const defaultCompanyDefaults = (): CompanyDefaults => ({
  quotationTerms: ['贸易条款：FOB。以上价格均按 FOB 条款报价，不含海运费和保险费。', '有效期：自报价日期起 7 天内有效（含报价当日）。', '付款方式：T/T，下单预付 50%，余款 50% 发货前付清。'],
  incoterm: 'FOB', payment: 'T/T，下单预付 50%，余款 50% 发货前付清', leadTime: '收到预付款后 25 天内发货',
});
const proformaTerms = ['请在付款时注明 PI 编号。', '银行手续费由汇款方承担。', '本形式发票经买方签字确认后生效。'];
const packingColumns = [
  ['index', '序号'], ['name', '品名'], ['model', '型号'], ['pack', '包装'], ['perCarton', '每箱数量'],
  ['quantity', '数量'], ['size', '纸箱尺寸'], ['cartons', '箱数'], ['volume', '体积'], ['grossWeight', '毛重'], ['netWeight', '净重'],
];
const classicPackingOrder = ['index', 'name', 'model', 'pack', 'perCarton', 'cartons', 'quantity', 'netWeight', 'grossWeight', 'volume'];
function defaultDocs(layout: CompanyTemplate['layout'], quotationTerms: string[]) {
  const packing = new Map(packingColumns.map(([key, label]) => [key, {key, label, visible: true}]));
  const packingKeys = layout === 'dongming' ? classicPackingOrder : [...packing.keys()].filter(key => key !== 'perCarton');
  const classicLabels: Record<string, string> = {model:'型号/规格', netWeight:'净重(KG)', grossWeight:'毛重(KG)', volume:'体积(CBM)'};
  const packingDefaults = packingKeys.map(key => {
    const column = packing.get(key)!;
    return {...column, label: (layout === 'dongming' && classicLabels[key]) || column.label};
  });
  return Object.fromEntries(docTypes.map(type => [type, {
    title: '',
    columns: type === 'packing' ? packingDefaults : type === 'contract' ? [] : orderProductColumns.map(col => ({...col, visible: true})),
    terms: type === 'quotation' ? [...quotationTerms] : type === 'proforma' ? [...proformaTerms] : [],
  }])) as Record<DocType, DocTemplate>;
}

function preset(layout: CompanyTemplate['layout'], name: string): CompanyTemplate {
  const {quotationTerms, ...trade} = defaultCompanyDefaults();
  return {id: `preset-${layout}`, companyId: '', name, revision: 1, disabled: false,
    layout, accent: '#194D85', logo: '', layoutOptions: {}, paper: 'portrait', language: layout === 'formal' ? 'zh' : 'vi',
    bankId: '', trade, contract: emptyContractDefaults(), docs: defaultDocs(layout, quotationTerms), labels: {}};
}
export const factoryTemplates = {
  'factory-grid': {name: '工厂全网格标准版', description: '全网格排版，适合报价、收款和出货', docTypes: [...nonContractDocTypes]},
  'factory-pi': {name: '工厂实战简洁版', description: '突出公司抬头、价格、折扣和收款信息', docTypes: [...nonContractDocTypes]},
  'factory-spec': {name: '机械图文参数报价版', description: '产品照片和参数并排，适合机械与成套设备报价', docTypes: ['quotation']},
} satisfies Record<string, {name: string; description: string; docTypes: DocType[]}>;

export const modernTemplates = {
  'modern-linear': {name: 'Linear 极简细线版', description: '极简细线与克制留白，覆盖全套五联单据', docTypes: [...docTypes]},
  'modern-sidebar': {name: 'Sidebar 左栏信息版', description: '左侧元信息导览与右侧明细主区，适合高频核对', docTypes: [...docTypes]},
  'modern-bold-header': {name: 'BoldHeader 品牌横幅版', description: '品牌主色横幅抬头与清晰汇总卡片，突出企业形象', docTypes: [...docTypes]},
  'modern-catalog': {name: 'Catalog 图文参数版', description: '突出产品缩略图与结构化规格参数，适合设备与选品报价', docTypes: [...docTypes]},
  'modern-bordered': {name: 'Bordered 经典外贸框线版', description: '标准国际贸易盒式表格网格，适合正式单证与合同', docTypes: [...docTypes]},
} satisfies Record<string, {name: string; description: string; docTypes: DocType[]}>;

export const builtinTemplates = {
  ...factoryTemplates,
  ...modernTemplates,
} satisfies Record<string, {name: string; description: string; docTypes: DocType[]}>;

export type BuiltinTemplateId = keyof typeof builtinTemplates;
export type ModernTemplateId = keyof typeof modernTemplates;
export const isModernTemplateId = (id: string | undefined): id is ModernTemplateId =>
  typeof id === 'string' && Object.hasOwn(modernTemplates, id);

const presets = [preset('formal', '正式'), preset('dongming', '经典双栏'),
  ...Object.entries(modernTemplates).map(([builtinId, {name, docTypes: types}]): CompanyTemplate => ({
    ...preset('formal', name), id: `preset-${builtinId}`,
    customTemplate: {engine: 'html', sourceKind: 'builtin', builtinId, docTypes: [...types], bilingualLabels: true},
    themeConfig: {
      accent: '#194D85',
      density: 'standard',
      fontSize: 'standard',
      showLogo: true,
      showSeal: true,
      showDeclaration: true,
      highlightWarningTerms: true,
    },
  })),
  ...Object.entries(factoryTemplates).map(([builtinId, {name, docTypes: types}]): CompanyTemplate => ({
    ...preset('formal', name), id: `preset-${builtinId}`,
    customTemplate: {engine: 'html', sourceKind: 'builtin', builtinId, docTypes: [...types], bilingualLabels: true},
  })),
];
export const customTemplateFor = (template: CompanyTemplate | undefined, view?: DocType) => {
  const custom = template?.customTemplate;
  if (!custom || !view) return undefined;
  if (view === 'contract') {
    return custom.docTypes?.includes('contract') ? custom : undefined;
  }
  return !custom.docTypes || custom.docTypes.includes(view) ? custom : undefined;
};
export const presetCompanyTemplates = () => structuredClone(presets);
export const isPresetTemplateId = (id: string) => presets.some(t => t.id === id);
export const companyTemplatesFor = (data: Data, companyId: string) => (data.companyTemplates ?? []).filter(t => t.companyId === companyId);
export const copyCompanyTemplate = (source: CompanyTemplate, companyId: string, name: string): CompanyTemplate =>
  ({...structuredClone(source), id: uid(), companyId, name: name.trim(), revision: 1, disabled: false, bankId: source.companyId === companyId ? source.bankId : ''});
export const newCompanyTemplate = (companyId: string, name = '标准') => copyCompanyTemplate(presets[0], companyId, name);

export function companyTemplateProblems(template: CompanyTemplate, company?: CompanyProfile, all: CompanyTemplate[] = []): string[] {
  const problems: string[] = [];
  if (!template.name.trim()) problems.push('请填写模板名称');
  if (isPresetTemplateId(template.id)) problems.push('预置模板只能复制');
  if (all.some(t => t.id !== template.id && t.companyId === template.companyId && t.name.trim() === template.name.trim())) problems.push('同一家公司已有同名模板');
  if (company && template.companyId !== company.id) problems.push('模板不属于这家公司');
  if (company && template.bankId && !company.banks?.some(bank => bank.id === template.bankId)) problems.push('请选择本公司的收款账号');
  if (company?.defaultTemplateId === template.id && template.disabled) problems.push('请先换一份默认模板');
  if (!template.customTemplate && template.layout === 'dongming' && !dongmingLanguages.includes(template.language)) problems.push('经典双栏版式只有中文和越南文');
  for (const type of docTypes) {
    const doc = template.docs[type];
    if (doc && 'layout' in doc && (type !== 'quotation' || (doc.layout !== undefined && doc.layout !== 'paramSheet')))
      problems.push('只有报价单可以选参数表版式');
    const cols = template.docs[type]?.columns;
    if (!cols || new Set(cols.map(c => c.key)).size !== cols.length || cols.some(c => !validTemplateColumn(type, c.key) || !c.label.trim())) {
      problems.push('请检查每份单据的栏目');
      break;
    }
  }
  return problems;
}

export const validTemplateColumn = (type: DocType, key: string) => type === 'packing'
  ? packingColumns.some(([k]) => k === key)
  : orderProductColumns.some(c => c.key === key) || validCustomColumnKey(key);

export function saveCompanyTemplate(data: Data, value: CompanyTemplate): Data {
  const company = data.companies?.find(c => c.id === value.companyId);
  if (!company) throw new Error('模板所属的公司不存在');
  const templates = data.companyTemplates ?? [];
  const previous = templates.find(t => t.id === value.id);
  if (previous && previous.companyId !== value.companyId) throw new Error('模板不属于这家公司');
  const template = {...structuredClone(value), name: value.name.trim(), revision: (previous?.revision ?? 0) + 1};
  const problem = companyTemplateProblems(template, company, templates)[0];
  if (problem) throw new Error(problem);
  return {...data, companyTemplates: previous ? templates.map(t => t.id === template.id ? template : t) : [...templates, template]};
}
export function setDefaultCompanyTemplate(data: Data, companyId: string, templateId: string): Data {
  const template = companyTemplatesFor(data, companyId).find(t => t.id === templateId && !t.disabled);
  if (!template) throw new Error('请选择可用的模板');
  return {...data, companies: data.companies?.map(c => c.id === companyId ? {...c, defaultTemplateId: template.id} : c)};
}
export const renameCompanyTemplate = (data: Data, template: CompanyTemplate, name: string) => saveCompanyTemplate(data, {...template, name});
export const setCompanyTemplateDisabled = (data: Data, template: CompanyTemplate, disabled: boolean) => saveCompanyTemplate(data, {...template, disabled});

export function upgradeCompanyTemplates(data: Data, newCompanyId?: string): Data {
  const hasHuawangProfile = Boolean(data.companies?.some(c => c.id === 'huawang'));
  const hasDongmingStandard = Boolean(data.companyTemplates?.some(t => t.id === 'standard/dongming'));
  let changed = !data.companyTemplates;
  const templates: CompanyTemplate[] = [];
  for (const t of data.companyTemplates ?? []) {
    if (!hasHuawangProfile && t.companyId === 'huawang') {
      changed = true;
      if (t.id === 'standard/huawang' && hasDongmingStandard) continue;
      templates.push({...t, id: t.id === 'standard/huawang' ? 'standard/dongming' : t.id, companyId: 'dongming'});
    } else {
      templates.push(t);
    }
  }
  const companies = data.companies?.map(company => {
    // Stable IDs let several open pages derive the same upgrade before anyone saves.
    const banks = company.banks ?? [{...company.bank, id: 'legacy-bank', name: '收款账号', disabled: false}];
    let owned = templates.filter(t => t.companyId === company.id);
    if (!owned.length) {
      const {quotationTerms, ...trade} = company.defaults;
      const fresh = newCompanyId === company.id;
      const base = {
        ...presets[0], layout: company.layout, accent: company.accent, logo: company.logo, language: company.language,
        trade, docs: defaultDocs(company.layout, quotationTerms),
        contract: fresh ? presets[0].contract : data.documentSettings?.contract ?? emptyContractDefaults(),
      };
      const bank = banks[0];
      owned = [{...structuredClone(base), id: fresh ? uid() : `standard/${company.id}`, companyId: company.id, name: '标准',
        bankId: fresh && !Object.values(company.bank).some(Boolean) ? '' : bank?.id ?? ''}];
      templates.push(...owned);
      changed = true;
    }
    const existingDefault = company.defaultTemplateId === 'standard/huawang' && company.id === 'dongming'
      ? 'standard/dongming'
      : company.defaultTemplateId;
    const defaultTemplateId = (existingDefault && owned.some(t => t.id === existingDefault && !t.disabled) ? existingDefault : undefined)
      ?? owned.find(t => !t.disabled)?.id;
    if (banks === company.banks && defaultTemplateId === company.defaultTemplateId) return company;
    changed = true;
    return {...company, banks, defaultTemplateId};
  });
  return changed ? {...data, companies, companyTemplates: templates} : data;
}

export const defaultCompanyTemplate = (data: Data, company: CompanyProfile) =>
  companyTemplatesFor(data, company.id).find(t => t.id === company.defaultTemplateId && !t.disabled);
