import type {DocType, TemplateFieldMapping} from '../../src/domain.ts';

export type WorkbookCell = {cell: string; row: number; col: number; text: string};
export type WorkbookSheet = {name: string; cells: WorkbookCell[]; merges: string[]};
export type WorkbookInspection = {sheets: WorkbookSheet[]; truncated: boolean; orientation?: string};

const values: Record<string, [string, string]> = {
  'doc.title': ['单据标题', 'quotation|price quotation|proforma invoice|pro forma invoice|commercial invoice|packing list|报价单|形式发票|商业发票|装箱单'],
  'doc.number': ['单据编号', 'no|number|document no|quotation no|invoice no|pi no|ci no|packing list no|编号|报价编号|发票号|单号'],
  'doc.date': ['单据日期', 'date|invoice date|quotation date|日期|开票日期|报价日期'],
  'seller.name': ['卖方公司', 'seller|shipper|exporter|supplier|卖方|供应商|发货人|出口商'],
  'buyer.name': ['买方公司', 'buyer|consignee|importer|sold to|bill to|customer|买方|客户|收货人|进口商'],
  'seller.address': ['卖方地址', 'seller address|shipper address|卖方地址|发货地址'],
  'buyer.address': ['买方地址', 'buyer address|consignee address|买方地址|收货地址'],
  'seller.contact': ['卖方联系人', 'seller contact|attention|attn|contact|卖方联系人|联系人'],
  'buyer.contact': ['买方联系人', 'buyer contact|买方联系人'],
  'seller.phone': ['卖方电话', 'tel|telephone|mobile|phone|seller phone|电话|手机'],
  'buyer.phone': ['买方电话', 'buyer phone|买方电话'],
  'seller.email': ['卖方邮箱', 'email|e mail|seller email|邮箱|电子邮件'],
  'buyer.email': ['买方邮箱', 'buyer email|客户邮箱|买方邮箱'],
  'seller.whatsapp': ['卖方 WhatsApp', 'whatsapp'],
  'seller.zalo': ['卖方 Zalo', 'zalo'],
  'seller.registration': ['卖方税号', 'seller tax|seller registration|统一社会信用代码|卖方税号'],
  'buyer.registration': ['买方税号', 'buyer tax|buyer registration|买方税号|客户税号'],
  'doc.declaration': ['交易声明', 'declaration|motto|交易声明|诚信条款'],
  'trade.incoterm': ['贸易术语', 'incoterm|incoterms|price term|trade term|贸易术语|价格条款'],
  'trade.currency': ['币种', 'currency|币种|货币'],
  'trade.payment': ['付款方式', 'payment|payment term|payment terms|付款|付款方式|付款条件'],
  'trade.paymentMethods': ['付款渠道', 'payment methods|payment method|付款渠道|汇款方式'],
  'trade.leadTime': ['交货期', 'lead time|delivery|delivery time|delivery date|交货期|交期'],
  'trade.validUntil': ['有效期', 'valid until|validity|有效期|有效日期'],
  'trade.origin': ['原产地', 'origin|country of origin|原产地|产地'],
  'trade.packaging': ['包装说明', 'packing details|packing method|包装说明|包装方式'],
  'shipping.loadingPlace': ['起运港', 'port of loading|loading port|pol|起运港|装运港'],
  'shipping.destination': ['目的港', 'port of discharge|port of destination|destination|pod|目的港|卸货港|目的地'],
  'shipping.transport': ['运输方式', 'transport|transport mode|运输方式'],
  'shipping.vehicle': ['运输班次', 'vessel|vessel voyage|航次|船名'],
  'shipping.shipDate': ['出货日期', 'shipping date|shipment date|出货日期|装运日期'],
  'shipping.marks': ['唛头', 'marks|shipping marks|唛头'],
  'bank.beneficiary': ['收款人', 'beneficiary|beneficiary name|account name|收款人|受益人|户名'],
  'bank.account': ['银行账号', 'account|account no|account number|bank account|iban|银行账号|开户账号|账号'],
  'bank.bank': ['开户银行', 'bank|bank name|beneficiary bank|开户行|开户银行|银行'],
  'bank.swift': ['银行识别码', 'swift|swift code|bic|银行识别码'],
  'bank.bankAddress': ['银行地址', 'bank address|银行地址'],
  'bank.beneficiaryAddress': ['收款人地址', 'beneficiary address|收款人地址|受益人地址'],
  'totals.subtotal': ['货值小计', 'subtotal|sub total|goods subtotal|货值小计|小计'],
  'totals.discount': ['折扣', 'discount|折扣|优惠'],
  'totals.freight': ['运费', 'freight|shipping cost|运费|海运费'],
  'totals.insurance': ['保险费', 'insurance|insurance fee|保险费'],
  'totals.fees': ['附加费用', 'other charges|附加费用|其他费用'],
  'totals.total': ['合计金额', 'grand total|total|total amount|amount due|总金额|总价|合计|合计金额|总计'],
  'totals.quantitySummary': ['数量合计', 'total quantity|总数量|数量合计'],
  'totals.amountInWords': ['大写金额', 'in words|say total|amount in words|大写金额|金额大写'],
  'packing.totalCartons': ['总箱数', 'total cartons|总箱数'],
  'packing.totalNetWeight': ['总净重', 'total net weight|总净重'],
  'packing.totalGrossWeight': ['总毛重', 'total gross weight|总毛重'],
  'packing.totalVolume': ['总体积', 'total volume|总体积'],
  termsText: ['条款和备注', 'remarks|notes|note|terms|terms and conditions|备注|条款|交易条款'],
  logo: ['公司标志', 'logo|公司标志'],
  seal: ['公司印章', 'stamp|seal|company seal|公章|印章'],
};

const itemColumns: Record<string, [string, string]> = {
  'item.index': ['商品序号', 'no|item no|line|index|序号|项次'],
  'item.name': ['商品名称', 'product|product name|item|item name|name|description|description of goods|goods description|品名|商品名称|产品名称|货物描述'],
  'item.model': ['商品型号', 'model|model no|型号'],
  'item.spec': ['商品规格', 'spec|size|specification|specifications|规格|型号规格'],
  'item.hsCode': ['海关编码', 'hs code|hs|海关编码|税则号'],
  'item.quantity': ['商品数量', 'qty|quantity|数量'],
  'item.unit': ['数量单位', 'unit|uom|单位'],
  'item.price': ['商品单价', 'unit price|price|fob price|单价'],
  'item.amount': ['商品金额', 'amount|total price|line total|total|金额'],
  'item.imageTag': ['产品图片', 'photo|picture|image|图片|产品图片'],
  'item.packing.packing': ['商品包装', 'packing|package|包装'],
  'item.packing.cartons': ['商品箱数', 'ctns|cartons|箱数'],
  'item.packing.perCarton': ['每箱件数', 'pcs per carton|pcs ctn|每箱数量'],
  'item.packing.size': ['纸箱尺寸', 'carton size|dimensions|纸箱尺寸|外箱尺寸'],
  'item.packing.netWeight': ['商品净重', 'net weight|net wt|n w|净重'],
  'item.packing.grossWeight': ['商品毛重', 'gross weight|gross wt|g w|毛重'],
  'item.packing.volume': ['商品体积', 'volume|cbm|体积'],
};
const generic = 'bank details|bank information|bank transfer details|beneficiary information|buyer signature|for buyer|for seller|authorized signature|signature|notify party|ship to|prepared by|approved by|acceptance|bank details|商品明细|装箱明细|交易条件|买方签章|卖方签章|签字|授权签署|通知人|收款银行信息|收款信息|银行信息|产品信息';
const currencyCode = '(?:USD|CNY|EUR|VND|RMB|HKD|JPY|GBP|AUD|CAD|SGD|KRW|THB|INR|[$€£¥￥₫₹₩₽])';
const currencyCaption = new RegExp(`(?:\\s*[（(]${currencyCode}[)）]|\\s*/\\s*${currencyCode})\\s*$`, 'i');
const replaceCurrencyCaption = (text: string) => text.replace(currencyCaption, match =>
  /^\s*\//.test(match) ? ' / {{totals.currency}}' : ' ({{totals.currency}})');
const normalize = (text: string) => text.normalize('NFKC').trim().toLowerCase().replace(currencyCaption, '')
  .replace(/\s*\((?:kgs?|m3|cbm|pcs)\)\s*$/i, '')
  .replace(/[.\s_:：/#()&·-]+/g, ' ').trim();
const aliases = (entries: Record<string, [string, string]>) => new Map(Object.entries(entries)
  .flatMap(([key, [, names]]) => names.split('|').map(name => [normalize(name), key] as const)));
const valueAliases = aliases(values), columnAliases = aliases(itemColumns);
const commonLabels = new Set(generic.split('|').map(normalize));
const lookup = (list: Map<string, string>, text: string) => list.get(normalize(text)) ??
  (text.includes('/') ? text.split('/').map(part => list.get(normalize(part))).find(Boolean) : undefined);
const isLabel = (text: string) => !!(lookup(valueAliases, text) || lookup(columnAliases, text) || commonLabels.has(normalize(text)));
const summaryLabels: Record<string, string> = {
  'terms.0.text': values.termsText[0],
  'packing.quantity': '数量合计',
  'bank.bankName': '开户银行',
  'totals.currency': '币种',
  'totals.feeItems': '附加费用明细',
  'seller.nameZh': '卖方中文名称',
  'seller.nameEn': '卖方英文名称',
  'seller.partner': '当地联系方',
  'seller.partnerAddress': '当地联系方地址',
  'shipping.originStatement': '原产地声明',
  'parties.seller': '卖方抬头',
  'parties.buyer': '买方抬头',
  'doc.titlePrimary': '单据主标题',
  'doc.titleSecondary': '单据副标题',
  'doc.pi': '形式发票号',
  'doc.sc': '合同号',
  'doc.ci': '商业发票号',
  'item.extras': '自定义商品栏目',
};
export const recognizedMapping = (path: string) => Object.hasOwn(summaryLabels, path) || Object.hasOwn(values, path) || Object.hasOwn(itemColumns, path);
export const templateMappingLabel = (path: string) => values[path]?.[0] ?? itemColumns[path]?.[0] ?? summaryLabels[path] ?? '单据内容';
const captionKeys: Record<string, string> = {
  'seller.name': 'seller', 'buyer.name': 'buyer', 'seller.contact': 'contact', 'seller.phone': 'phone', 'seller.email': 'email',
  'bank.bank': 'bankName', termsText: 'terms', 'trade.packaging': 'packaging', 'totals.quantitySummary': 'quantity',
  'item.packing.packing': 'packaging', 'item.packing.netWeight': 'netWeight', 'item.packing.grossWeight': 'grossWeight',
};
function caption(path: string | undefined) {
  if (!path || /(?:^packing\.total|\.address|\.perCarton|\.imageTag|\.transport|\.vehicle|\.shipDate|\.marks)/.test(path)) return;
  const key = captionKeys[path] ?? path.split('.').at(-1)!;
  if (!['logo', 'seal', 'title'].includes(key)) return '{{labels.' + key + '}}';
}

type ModelMapping = {sheet: string; cell: string; placeholder: string};
const colNumber = (letters: string) => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);
const columnName = (col: number): string => col <= 26 ? String.fromCharCode(64 + col) :
  columnName(Math.floor((col - 1) / 26)) + columnName((col - 1) % 26 + 1);

function mergedAddress(sheet: WorkbookSheet, row: number, col: number) {
  for (const range of sheet.merges) {
    const match = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);
    if (match && row >= Number(match[2]) && row <= Number(match[4]) && col >= colNumber(match[1]) && col <= colNumber(match[3]))
      return {cell: match[1] + match[2], row: Number(match[2])};
  }
  return {cell: columnName(col) + row, row};
}
const availableCell = (sheet: WorkbookSheet, row: number, col: number) =>
  mergedAddress(sheet, row, col).cell === columnName(col) + row;
const footerColumns: Record<string, string> = {
  'item.packing.cartons': 'packing.totalCartons', 'item.packing.netWeight': 'packing.totalNetWeight',
  'item.packing.grossWeight': 'packing.totalGrossWeight', 'item.packing.volume': 'packing.totalVolume',
};
const mainTotal = (path: string | undefined) => path === 'totals.total' || path === 'totals.subtotal';
const inlineLabel = (text: string) => /^(.{1,48}?)[：:]\s*(\S.*)$/s.exec(text);
const fieldLabel = (cell: WorkbookCell) => inlineLabel(cell.text)?.[1] ?? cell.text;

export function mapWorkbook(inspection: WorkbookInspection, supplied: unknown = [], bilingual = false, docType?: DocType) {
  const suppliedMappings = Array.isArray(supplied) ? supplied.filter((entry): entry is ModelMapping =>
    entry && typeof entry.sheet === 'string' && typeof entry.cell === 'string' && typeof entry.placeholder === 'string' &&
    recognizedMapping(entry.placeholder)).slice(0, 600) : [];
  const fieldMappings: TemplateFieldMapping[] = [];
  const warnings: string[] = [];
  const edits: Record<string, {cells: Record<string, string>; removeRows: number[]}> = Object.create(null);
  let foundItems = false;
  let removed = 0;
  for (const sheet of inspection.sheets) {
    const cells = new Map(sheet.cells.map(cell => [cell.cell, cell]));
    const rows = new Map<number, WorkbookCell[]>();
    for (const cell of sheet.cells) rows.set(cell.row, [...(rows.get(cell.row) ?? []), cell]);
    const mappings = new Map<string, {path: string; prefix?: string}>();
    const set = (cell: string, path: string, prefix?: string) => {
      if (!mappings.has(cell)) mappings.set(cell, {path, prefix});
    };
    const detected = [...rows].map(([row, entries]) => ({
      row, columns: entries.flatMap(cell => {
        const path = lookup(columnAliases, cell.text);
        return path ? [{cell, path}] : [];
      }),
    })).filter(entry => entry.columns.length >= 2 && entry.columns.some(c => ['item.name', 'item.model'].includes(c.path)) &&
      entry.columns.some(c => ['item.quantity', 'item.price', 'item.amount', 'item.spec', 'item.packing.cartons'].includes(c.path)))
      .sort((a, b) => b.columns.length - a.columns.length || a.row - b.row)[0];
    const model = suppliedMappings.filter(entry => entry.sheet === sheet.name && cells.has(entry.cell));
    const modelRows = new Map<number, number>();
    for (const entry of model) {
      if (!entry.placeholder.startsWith('item.')) continue;
      const cell = cells.get(entry.cell)!;
      if (!isLabel(cell.text)) modelRows.set(cell.row, (modelRows.get(cell.row) ?? 0) + 1);
    }
    const suggestedRow = [...modelRows].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    const header = detected?.row;
    const itemRow = header === undefined ? (suggestedRow && suggestedRow[1] >= 2 ? suggestedRow[0] : undefined) : header + 1;
    for (const entry of model) {
      const cell = cells.get(entry.cell)!;
      if (entry.placeholder.startsWith('item.') && cell.row !== itemRow) continue;
      const prefix = /^(.*?)[：:]\s*\S/.exec(cell.text)?.[1];
      if (!isLabel(cell.text) || (entry.placeholder === 'doc.title' && lookup(valueAliases, cell.text) === 'doc.title'))
        set(cell.cell, entry.placeholder === 'terms.0.text' ? 'termsText' : entry.placeholder, prefix && isLabel(prefix) ? prefix.trim() : undefined);
    }
    const consumedRows = new Set<number>();
    if (itemRow !== undefined) {
      foundItems = true;
      for (const {cell, path} of detected?.columns ?? []) {
        if (availableCell(sheet, itemRow, cell.col)) mappings.set(columnName(cell.col) + itemRow, {path});
      }
      for (let n = itemRow + 1; rows.has(n); n++) {
        const entries = rows.get(n)!;
        if (entries.some(entry => {
          const exact = lookup(valueAliases, fieldLabel(entry));
          return exact && /^(?:totals|bank|packing\.total|terms|trade\.|shipping\.)/.test(exact);
        })) break;
        const aligned = (detected?.columns ?? []).filter(({cell}) => entries.some(value => value.col === cell.col && !isLabel(value.text)));
        if (aligned.length < 2 || !aligned.some(({path, cell}) => /\.(?:quantity|price|amount|cartons)$/.test(path) &&
          entries.some(value => value.col === cell.col && /^[-+]?\d|^=/.test(value.text)))) break;
        consumedRows.add(n);
      }
    }
    const columns = new Map<number, string>();
    if (itemRow !== undefined) {
      for (const entry of model) {
        const cell = cells.get(entry.cell)!;
        if (cell.row === itemRow && entry.placeholder.startsWith('item.')) columns.set(cell.col, entry.placeholder);
      }
      for (const {cell, path} of detected?.columns ?? []) columns.set(cell.col, path);
    }
    const footerLabels = new Map<string, {text: string; path: string}>();
    for (const [row, entries] of rows) {
      if (itemRow === undefined || row <= itemRow || consumedRows.has(row)) continue;
      const label = entries.find(cell => mainTotal(lookup(valueAliases, fieldLabel(cell))));
      if (!label) continue;
      const text = fieldLabel(label);
      const amountPath = lookup(valueAliases, text)!;
      const inlineTotal = inlineLabel(label.text);
      const totalColIsAmount = columns.get(label.col) === 'item.amount';
      if (inlineTotal && totalColIsAmount && docType !== 'packing') {
        mappings.set(label.cell, {path: amountPath, prefix: replaceCurrencyCaption(text.trim())});
      } else {
        footerLabels.set(label.cell, {text, path: amountPath});
        mappings.delete(label.cell);
      }
      for (const cell of entries) {
        if (mainTotal(mappings.get(cell.cell)?.path) || /^(?:packing\.|totals\.quantitySummary)/.test(mappings.get(cell.cell)?.path ?? ''))
          mappings.delete(cell.cell);
      }
      // A merged total may span the quantity and amount columns. Reserve it for the amount.
      const aligned = [...columns].sort((a, b) => Number(b[1] === 'item.amount') - Number(a[1] === 'item.amount'));
      const claimed = new Set<string>();
      for (const [col, key] of aligned) {
        const path = key === 'item.amount' && docType !== 'packing' ? amountPath :
          key === 'item.quantity' ? (docType === 'packing' ? 'packing.quantity' : 'totals.quantitySummary') : footerColumns[key];
        if (!path) continue;
        const address = mergedAddress(sheet, row, col);
        const source = cells.get(address.cell);
        if (address.row !== row || address.cell === label.cell || claimed.has(address.cell) || (source && isLabel(source.text))) continue;
        mappings.set(address.cell, {path});
        claimed.add(address.cell);
      }
    }
    const buyerColumn = sheet.cells.find(cell => lookup(valueAliases, cell.text) === 'buyer.name')?.col;
    for (const cell of sheet.cells) {
      if (cell.row === header || cell.row === itemRow || consumedRows.has(cell.row) || footerLabels.has(cell.cell)) continue;
      const inline = inlineLabel(cell.text);
      let path = lookup(valueAliases, inline ? inline[1] : cell.text);
      const address = normalize(inline?.[1] ?? cell.text);
      if (!path && address === 'address') path = buyerColumn && cell.col >= buyerColumn ? 'buyer.address' : 'seller.address';
      if (buyerColumn && cell.col >= buyerColumn && ['seller.contact', 'seller.phone'].includes(path || '')) path = path!.replace('seller.', 'buyer.');
      if (!path) continue;
      if (inline) { set(cell.cell, path, replaceCurrencyCaption(inline[1].trim())); continue; }
      if (path === 'doc.title' || path === 'logo' || path === 'seal') { set(cell.cell, path); continue; }
      const next = rows.get(cell.row)?.find(candidate => candidate.col > cell.col);
      const isParty = path === 'seller.name' || path === 'buyer.name';
      // Side-by-side party labels often have their values one line down.
      const below = cells.get(columnName(cell.col) + (cell.row + 1));
      if (isParty && below && !isLabel(below.text) && below.row !== header) set(below.cell, path);
      else if (next && !isLabel(next.text)) set(next.cell, path);
      else if (path === 'termsText' && below && !isLabel(below.text) && !consumedRows.has(below.row)) set(below.cell, path);
      else if (!isParty && availableCell(sheet, cell.row, cell.col + 1) && cell.col < 150) {
        const adjacent = columnName(cell.col + 1) + cell.row;
        if (!cells.has(adjacent) && !next) set(adjacent, path);
      }
    }
    const output: Record<string, string> = Object.create(null);
    for (const cell of sheet.cells) {
      const footer = footerLabels.get(cell.cell);
      if (cell.row !== itemRow && !consumedRows.has(cell.row) && (footer || isLabel(cell.text)) && !mappings.has(cell.cell)) {
        const path = footer?.path ?? (cell.row === header ? lookup(columnAliases, cell.text) : lookup(valueAliases, cell.text));
        const label = replaceCurrencyCaption((footer?.text ?? cell.text).trim().slice(0, 150));
        output[cell.cell] = (bilingual && caption(path)) || label.slice(0, 150);
      }
      else if (!mappings.has(cell.cell)) removed++;
    }
    for (const [cell, {path, prefix}] of mappings) {
      output[cell] = (prefix ? ((bilingual && caption(path)) || prefix) + ': ' : '') + '{{' + path + '}}';
      fieldMappings.push({originalText: cells.get(cell)?.text ?? '', placeholder: path, label: templateMappingLabel(path), location: sheet.name + ' · ' + cell});
    }
    edits[sheet.name] = {cells: output, removeRows: [...consumedRows]};
  }
  if (!foundItems) warnings.push('没找到商品明细表。请确认预览后再保存。');
  if (removed) warnings.push('未识别的旧文字和数字已清空，请核对示例预览。');
  if (inspection.truncated) warnings.push('原表内容较多，只识别了前面的单据区域。');
  return {edits, fieldMappings: fieldMappings.slice(0, 2000), warnings};
}

export const workbookMappingPrompt = Object.entries({...values, ...itemColumns})
  .map(([key, [label]]) => key + ' ' + label).join('\n');
