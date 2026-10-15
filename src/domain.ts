import Decimal from 'decimal.js';

export type FieldType = 'text' | 'number' | 'date' | 'image' | 'select';
export type FieldOption = { code: string; label: string };
export type CommonTerm = { id: string; name: string; text: string };
export type Extra = { options?: FieldOption[]; id: string; label: string; type: FieldType; value: string; required?: boolean; showInPdf?: boolean; columnKey?: string };
export type Company = { name: string; address: string; contact: string; phone: string; zalo: string; email: string; partner: string; partnerAddress: string };
export type Product = { id: string; name: string; model: string; spec: string; quantity: string; unit: string; price: string; image: string; extras: Extra[] };
export type Fee = { id: string; name: string; amount: string };
export type ProductColumn = { options?: FieldOption[]; key: string; label: string; type?: FieldType };
export type Scheme = { kind?: 'product'; image?: string; totalLabel?: string; showQuantityTotal?: boolean; aggregateTiers?: boolean; productColumns?: ProductColumn[]; id: string; name: string; condition: string; trade: string; terms: string; products: Product[]; fees: Fee[]; discount: string; extras: Extra[] };
export type LayoutOptions = { fontSize?: 'compact' | 'standard' | 'large'; margin?: 'compact' | 'standard' | 'wide'; imageSize?: 'small' | 'medium'; columnWidths?: Record<string, number> };
export type Template = { layout?: 'dongming' | 'standard'; layoutOptions?: LayoutOptions; id: string; name: string; description: string; accent: string; status: 'published' | 'draft' | 'inactive'; version: number; fields: Extra[]; sections: string[]; paper: 'portrait' | 'landscape' };
export type Quote = { id: string; number: string; title: string; date: string; customer: string; customerContact: string; phone: string; currency: string; mode: 'order' | 'unit'; company: Company; template: Template; schemes: Scheme[]; extras: Extra[]; revision: number; previewRevision: number; updated: string; demo: boolean };
export type Data = { commonTerms?: CommonTerm[]; version: 1; company: Company; templates: Template[]; templateVersions?: Template[]; templateDrafts?: Template[]; quotes: Quote[] };

export const uid = () => crypto.randomUUID();
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const company: Company = {
  name: '河北沙河市东明玻璃制品有限公司', address: '中国河北省邢台市沙河市西冯村', contact: 'Gene', phone: '+84 0343230724', zalo: '+84 14783184703', email: '3494690535@qq.com', partner: '越南华旺国际贸易有限责任公司', partnerAddress: '越南河内市龙边坊八块路565巷110A号',
};
export const currencyNames: Record<string, string> = { USD: '美元 USD', CNY: '人民币 CNY', VND: '越南盾 VND', EUR: '欧元 EUR' };
export const digits = (currency: string) => currency === 'VND' ? 0 : 2;
const decimal = (v: string) => new Decimal(v || '0');
export const validDecimal = (v: string, positive = false) => /^\d+(\.\d+)?$/.test(v) && decimal(v).isFinite() && (positive ? decimal(v).gt(0) : decimal(v).gte(0));
export function lineAmount(p: Product, currency: string) {
  if (!validDecimal(p.quantity, true) || !validDecimal(p.price)) return null;
  return decimal(p.quantity).mul(p.price).toDecimalPlaces(digits(currency), Decimal.ROUND_HALF_UP);
}
export function totals(s: Scheme, currency: string) {
  const lines = s.products.map(p => lineAmount(p, currency));
  const invalid = !s.products.length || lines.some(x => x === null) || (s.discount !== '' && !validDecimal(s.discount)) || s.fees.some(f => !validDecimal(f.amount));
  const subtotal = lines.reduce<Decimal>((sum, v) => sum.plus(v || 0), new Decimal(0));
  const discount = validDecimal(s.discount) ? decimal(s.discount).toDecimalPlaces(digits(currency), Decimal.ROUND_HALF_UP) : new Decimal(0);
  const fees = s.fees.reduce((sum, f) => sum.plus(validDecimal(f.amount) ? decimal(f.amount).toDecimalPlaces(digits(currency), Decimal.ROUND_HALF_UP) : 0), new Decimal(0));
  return { subtotal, discount, fees, total: subtotal.minus(discount).plus(fees), invalid };
}
export function money(value: Decimal | string | number | null, currency: string) {
  if (value === null) return '—';
  return new Decimal(value).toFixed(digits(currency), Decimal.ROUND_HALF_UP).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
export function product(): Product { return { id: uid(), name: '', model: '', spec: '', quantity: '', unit: '瓶', price: '', image: '', extras: [] }; }
export function scheme(_index = 1): Scheme { return { id: uid(), name: '', condition: '', trade: 'FOB', terms: '', products: [product()], fees: [], discount: '', extras: [] }; }
export function copyScheme(source: Scheme): Scheme {
  const s = structuredClone(source);
  s.id = uid(); s.name = s.name.trim() ? `${s.name} · 副本` : '';
  s.products.forEach(p => { p.id = uid(); p.extras.forEach(f => f.id = uid()); });
  s.fees.forEach(f => f.id = uid()); s.extras.forEach(f => f.id = uid());
  return s;
}
export function createQuote(template: Template, profile: Company, existing: Quote[]): Quote {
  return { id: uid(), number: '', title: '', date: today(), customer: '', customerContact: '', phone: '', currency: 'USD', mode: 'order', company: structuredClone(profile), template: structuredClone(template), schemes: [scheme()], extras: template.fields.map(f => ({ ...structuredClone(f), id: uid() })), revision: 1, previewRevision: 0, updated: new Date().toISOString(), demo: false };
}
export function quoteErrors(q: Quote): string[] {
  const errors: string[] = [];
  if (!q.number.trim()) errors.push('请填写报价编号');
  else if (q.number.trim().length > 80 || /[\\/:*?"<>|\x00-\x1f]/.test(q.number)) errors.push('报价编号限 80 字，不可包含斜杠、冒号等文件名特殊字符');
  if (!q.date) errors.push('请选择报价日期');
  if (!q.company.name.trim()) errors.push('请填写本单报价公司名称');
  const extras = (fs: Extra[], location: string) => fs.forEach(f => { if (f.required && !f.value.trim()) errors.push(`${location}：请填写${f.label}`); if(f.type==='select' && f.value && !f.options?.some(o=>o.code===f.value))errors.push(`${location}：请重新选择${f.label}`); });
  extras(q.extras, '报价信息');
  q.schemes.forEach((s, si) => {
    const name = `方案 ${si + 1}`;
    if (!s.products.length) errors.push(`${name}：至少添加一个产品`);
    extras(s.extras, name);
    s.products.forEach((p, pi) => {
      const loc = `${name} / 产品 ${pi + 1}`;
      if (!p.name.trim()) errors.push(`${loc}：请填写产品名称`);
      if (!p.unit.trim()) errors.push(`${loc}：请填写单位`);
      if (q.mode === 'order' && !validDecimal(p.quantity, true)) errors.push(`${loc}：请填写大于 0 的数量`);
      if (p.quantity.includes('.') && p.quantity.split('.')[1].length > 4) errors.push(`${loc}：数量最多 4 位小数`);
      if (!validDecimal(p.price)) errors.push(`${loc}：请填写有效单价（可以为 0）`);
      if (p.price.includes('.') && p.price.split('.')[1].length > 6) errors.push(`${loc}：单价最多 6 位小数`);
      extras(p.extras, loc);
    });
    if (s.discount !== '' && !validDecimal(s.discount)) errors.push(`${name}：折扣应为非负金额`);
    s.fees.forEach((f, fi) => { if (!f.name.trim() || !validDecimal(f.amount)) errors.push(`${name} / 费用 ${fi + 1}：请填写费用名称与金额`); });
  });
  return errors;
}
export function seed(): Data {
  const templates: Template[] = [
    { id: 'dongming', name: '东明玻璃 · 产品报价', description: '公司双栏抬头 · 图文产品明细 · 多套方案', accent: '#194D85', status: 'published', version: 1, fields: [], sections: ['公司抬头', '客户与报价信息', '产品报价方案', '条款与说明', '页脚'], paper: 'portrait' },
    { id: 'standard', layout: 'standard', name: '标准商务报价', description: '简洁抬头 · 无图明细 · 通用业务字段', accent: '#384b5d', status: 'published', version: 1, fields: [], sections: ['公司抬头', '客户与报价信息', '产品报价方案', '条款与说明', '页脚'], paper: 'portrait' },
  ];
  const q = createQuote(templates[0], company, []);
  q.id = 'demo'; q.title = '玻璃水瓶 · 越南渠道报价'; q.number = 'QT-DEMO-001'; q.date = '2026-10-12'; q.customer = '越南渠道客户（示例）'; q.customerContact = '采购负责人（示例）'; q.demo = true;
  q.schemes = [{ ...scheme(), name: '标准瓶型方案', condition: '5,000 瓶采购方案（演示数据）', terms: '包装：常规出口纸箱。\n配件：含银色铝盖。\n交期、付款条件以业务人员填写内容为准。', products: [{ ...product(), name: '透明玻璃水瓶', model: 'WB-500', spec: '500 ml · 透明玻璃 · 银色铝盖', quantity: '5000', price: '0.35' }], discount: '50', fees: [{ id: uid(), name: '模具费（另收一次）', amount: '100' }] }];
  return { version: 1, company: structuredClone(company), templates, quotes: [q] };
}

// Old local drafts omit productColumns; keep their data and use the default order.
export const defaultProductColumns: ProductColumn[] = [
  { key: 'index', label: '序号' }, { key: 'name', label: '产品名称' },
  { key: 'image', label: '产品图片' }, { key: 'model', label: '产品型号' }, { key: 'spec', label: '规格与配件' },
  { key: 'quantity', label: '数量' }, { key: 'price', label: '单价' }, { key: 'amount', label: '金额' },
];
export const columnsFor = (s: Scheme): ProductColumn[] => {
  const columns = s.productColumns ?? defaultProductColumns;
  if (columns.some(c => c.key === 'model')) return columns;
  const upgraded = [...columns];
  upgraded.splice(Math.max(0, upgraded.findIndex(c => c.key === 'spec')), 0, {key:'model',label:'产品型号'});
  return upgraded;
};
export function addProductColumn(s: Scheme, label: string, type: FieldType, options?: FieldOption[]) {
  const column = { key: `custom-${uid()}`, label: label.trim(), type, ...(type==='select'?{options:structuredClone(options??[])}:{}) };
  s.productColumns = [...columnsFor(s), column];
  return column;
}
export function setProductField(p: Product, column: ProductColumn, value: string) {
  const existing = p.extras.find(f => f.columnKey === column.key);
  if (existing) {existing.value = value;if(column.type==='select')existing.options=structuredClone(column.options??[]);}
  else p.extras.push({ id: uid(), columnKey: column.key, label: column.label, type: column.type!, value, ...(column.type==='select'?{options:structuredClone(column.options??[])}:{}) });
}
export function moveColumn(s: Scheme, index: number, direction: -1 | 1) {
  const columns = [...columnsFor(s)]; const target = index + direction;
  if (target < 0 || target >= columns.length) return;
  [columns[index], columns[target]] = [columns[target], columns[index]];
  s.productColumns = columns;
}

export function reorderColumn(s: Scheme, sourceKey: string, targetKey: string) {
  const columns = [...columnsFor(s)];
  const from = columns.findIndex(c => c.key === sourceKey), to = columns.findIndex(c => c.key === targetKey);
  if (from < 0 || to < 0 || from === to) return;
  const [column] = columns.splice(from, 1); columns.splice(to, 0, column);
  s.productColumns = columns;
}
export function removeProductColumn(s: Scheme, key: string) {
  const column = columnsFor(s).find(c => c.key === key);
  if (!column?.type) return;
  s.productColumns = columnsFor(s).filter(c => c.key !== key);
  s.products.forEach(p => { p.extras = p.extras.filter(f => f.columnKey !== key); });
}

export function fieldDisplayValue(field: Extra): string {
  return field.type==='select'?(field.options?.find(o=>o.code===field.value)?.label??''):field.value;
}
export function validOptions(options: FieldOption[] | undefined): boolean {
  return !!options?.length && options.every(o=>o.code.trim() && o.label.trim()) && new Set(options.map(o=>o.code)).size===options.length;
}
export function applyCommonTerm(current:string,text:string,mode:'append'|'replace'):string {
  return mode==='replace' || !current.trim() ? text : `${current}\n\n${text}`;
}

export function initialWorkspace():Data {const {quotes:_quotes,...data}=seed();return {...data,templates:data.templates.filter(t=>t.id==='dongming'),quotes:[]};}

export function setProductGrouping(s: Scheme, enabled: boolean) {
  if(enabled){
    const images=[...new Set(s.products.map(p=>p.image).filter(Boolean))];
    const names=[...new Set(s.products.map(p=>p.name.trim()).filter(Boolean))];
    if(images.length>1 || names.length>1)throw new Error('本组包含不同产品，请先拆分为独立产品组。');
    s.kind='product';s.image=s.image||images[0]||'';
    s.products.forEach(p=>{p.image='';p.name=names[0]||'';});
    s.aggregateTiers ??= true;
  }else{
    if(s.image)s.products.forEach(p=>{if(!p.image)p.image=s.image!;});
    delete s.kind;delete s.image;
  }
}
export function schemeTotalLabel(s: Scheme, multiple=true): string {
  const label=s.totalLabel?.trim() || (s.kind==='product'?'本款合计':multiple?'本方案合计':'报价合计');
  const units=new Set(s.products.map(p=>p.unit));
  if(!s.showQuantityTotal || units.size!==1 || s.products.some(p=>!validDecimal(p.quantity,true)))return label;
  const qty=s.products.reduce((n,p)=>n.plus(p.quantity),new Decimal(0)).toFixed().replace(/\B(?=(\d{3})+(?!\d))/g,',');
  return `${label}（${qty} ${s.products[0].unit}）`;
}
