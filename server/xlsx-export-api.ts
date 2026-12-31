import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import type {Connect} from 'vite';
import {presetCompanyTemplates} from '../src/company-templates.ts';
import {documentTemplate, documentView} from '../src/documents.ts';
import {docTypeNames, isDocType, quoteErrors, validDecimal, type CompanyTemplate, type DocType, type Quote} from '../src/domain.ts';
import {isTranslationLanguage, type Localization, type TranslationLanguage} from '../src/localization.ts';
import {buildCustomTemplateContext} from '../src/template-context.ts';
import {ApiError} from './api-error.ts';
import {jsonReply, readSubmission} from './api-plugin.ts';
import {checkWrite, requestUser} from './auth.ts';
import {ConcurrencyGate, requestAbort} from './http/budget.ts';
import {requestUrl} from './http/guards.ts';
import {buildRenderInput} from './render-input.ts';
import {store, workspaceId} from './store.ts';
import {runTemplateProgram, templatePython} from './templates/engine.ts';

const xlsxGate = new ConcurrencyGate(2, 6, 15_000);
const exportScript = resolve('server/pdf/export_xlsx.py');

const englishDocNames: Record<DocType, string> = {
  quotation: 'Quotation',
  proforma: 'Proforma_Invoice',
  contract: 'Sales_Contract',
  commercial: 'Commercial_Invoice',
  packing: 'Packing_List',
};

const xlsxSupportedDocs = new Set<DocType>(['quotation', 'proforma', 'commercial', 'packing']);

function fallbackTemplate(order: Quote): CompanyTemplate {
  const base = presetCompanyTemplates()[0];
  return {
    ...base,
    accent: order.template.accent || base.accent,
    logo: order.template.logo || base.logo,
    paper: order.template.paper || base.paper,
    layoutOptions: order.template.layoutOptions ?? base.layoutOptions,
  };
}

/**
 * Build a strictly sanitized payload for .xlsx export.
 * Physically excludes internal `doc.label`, cost/margin data, customer notes, and hidden extras.
 */
export function buildSafeXlsxPayload(
  order: Quote,
  view: DocType,
  localization?: Localization,
) {
  if (!xlsxSupportedDocs.has(view)) {
    throw new ApiError(400, '销售合同请使用 PDF 导出，Excel 导出支持报价单、形式发票、商业发票和装箱单');
  }
  const template = documentTemplate(order, view) ?? fallbackTemplate(order);
  const input = buildRenderInput(order, template.layout, localization, view, undefined, true);
  // Strip any internal label before context creation so it can never reach the spreadsheet.
  if (input.doc && 'label' in input.doc) {
    delete (input.doc as Record<string, unknown>).label;
  }
  const context = buildCustomTemplateContext(input, view, template);
  return {
    doc: context.doc,
    labels: context.labels,
    seller: context.seller,
    buyer: context.buyer,
    trade: context.trade,
    shipping: context.shipping,
    bank: context.bank,
    totals: context.totals,
    packing: context.packing,
    items: context.items.map((item, idx) => {
      const rawPrice = input.schemes[0]?.products[idx]?.price?.trim() ?? '';
      return {
        index: item.index,
        name: item.name,
        model: item.model,
        spec: item.spec,
        hsCode: item.hsCode,
        quantity: item.quantity,
        unit: item.unit,
        price: view === 'packing' ? '' : (validDecimal(rawPrice) ? rawPrice : item.price),
        amount: item.amount,
        extras: item.extras,
        packing: item.packing,
      };
    }),
    terms: context.terms,
    logoImg: context.logoImg,
    accentColor: context.accentColor,
    currencyDigits: context.currencyDigits,
    orientation: template.paper,
  };
}

export function xlsxFilename(order: Quote, view: DocType, language?: string): string {
  const number = (order.doc?.docs?.[view]?.number || order.number || 'document').trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  if (language && language !== 'zh') {
    return `${englishDocNames[view]}_${number}_${language.toUpperCase()}.xlsx`;
  }
  return `${docTypeNames[view]}_${number}.xlsx`;
}

export async function generateOrderXlsx(
  order: Quote,
  view: DocType,
  signal: AbortSignal,
  localization?: Localization,
): Promise<{buffer: Buffer; filename: string}> {
  const payload = buildSafeXlsxPayload(order, view, localization);
  const baseDir = join(tmpdir(), 'trade-kit-xlsx');
  await mkdir(baseDir, {recursive: true});
  const dir = await mkdtemp(join(baseDir, 'out-'));
  try {
    const outPath = join(dir, 'export.xlsx');
    await runTemplateProgram(templatePython, [exportScript, outPath], signal, payload, 45_000);
    const buffer = await readFile(outPath);
    return {
      buffer,
      filename: xlsxFilename(order, view, localization?.language),
    };
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

async function loadOptionalLocalization(order: Quote, language: TranslationLanguage): Promise<Localization | undefined> {
  try {
    const row = (await store.pool.query(
      "SELECT * FROM localizations WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3 AND status='succeeded' ORDER BY version DESC LIMIT 20",
      [workspaceId, order.id, order.revision],
    )).rows.find((entry: {language?: string; strategy?: string}) =>
      (entry.language ?? (entry.strategy === 'gemini-vi-v3' ? 'vi' : undefined)) === language,
    );
    if (!row) return undefined;
    return {
      id: row.id,
      quoteId: order.id,
      revision: order.revision,
      version: row.version,
      status: row.status,
      entries: row.entries,
      model: row.model,
      language,
    };
  } catch {
    return undefined;
  }
}

export function xlsxExportMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const {pathname} = requestUrl(req);
    const match = pathname.match(/^\/api\/orders\/([^/]+)\/export-xlsx$/);
    if (!match) return next();
    const reply = jsonReply(res, 'private, no-store');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const {signal, dispose} = requestAbort(req, res);
    try {
      if (!requestUser(req)) return reply(401, {error: '请先登录'});
      if (req.method !== 'POST') return reply(405, {error: '不支持这个操作'});
      checkWrite(req, '不允许跨站导出 Excel', '请使用 JSON 数据');
      const parsed = await readSubmission(req, 64 * 1024);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        Object.keys(parsed).some(k => !['docType', 'expectedRevision', 'language'].includes(k))) {
        throw new ApiError(400, '导出参数无效');
      }
      const {docType = 'quotation', expectedRevision, language} = parsed as {
        docType?: unknown; expectedRevision?: unknown; language?: unknown;
      };
      if (!isDocType(docType)) throw new ApiError(400, '单据类型无效');
      if (!xlsxSupportedDocs.has(docType)) {
        throw new ApiError(400, '销售合同请使用 PDF 导出，Excel 导出支持报价单、形式发票、商业发票和装箱单');
      }
      if (expectedRevision !== undefined && !Number.isSafeInteger(expectedRevision)) {
        throw new ApiError(400, '订单版本无效');
      }
      if (language !== undefined && language !== 'zh' && !isTranslationLanguage(language)) {
        throw new ApiError(400, '目标语言无效');
      }

      let orderId: string;
      try { orderId = decodeURIComponent(match[1]); }
      catch { throw new ApiError(400, '订单编号无效'); }
      const {quote: order} = await store.quote(orderId);
      if (order.docType !== 'order') return reply(404, {error: '没有找到这张订单'});
      if (expectedRevision !== undefined && order.revision !== expectedRevision) {
        return reply(409, {error: '订单刚刚在其他地方被修改过，请刷新核对最新内容后再导出 Excel'});
      }
      const problems = quoteErrors(documentView(order, docType));
      if (problems.length) {
        throw new ApiError(400, problems.slice(0, 3).join('；'));
      }
      const localization = language && language !== 'zh' && isTranslationLanguage(language)
        ? await loadOptionalLocalization(order, language)
        : undefined;

      const {buffer, filename} = await xlsxGate.run(
        () => generateOrderXlsx(order, docType, signal, localization),
        signal,
      );
      if (signal.aborted || res.destroyed) return;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="export.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      res.end(buffer);
    } catch (e) {
      if (signal.aborted || res.destroyed) return;
      reply(e instanceof ApiError ? e.status : 503, {
        error: e instanceof ApiError ? e.message : 'Excel 导出暂时不可用，请稍后重试',
      });
    } finally {
      dispose();
    }
  };
}
