import Decimal from 'decimal.js';
import type {
  KbAsset,
  KbAssetImageUploadRequest,
  KbAssetImageUploadResponse,
  KbAssetWriteInput,
  KbCompanyConfig,
  KbCompanyConfigPatch,
  KbEntry,
  KbEntryWriteInput,
  KbExportBundle,
  KbFormulaMode,
  KbImportApplyRequest,
  KbImportPreviewRequest,
  KbImportRun,
  KbPricingConfig,
  KbProductSyncResponse,
  KbQuoteRow,
  KbQuoteWriteInput,
  KbRecallTestRequest,
  KbRecallTestResponse,
  KbWorkspaceResponse,
} from '../kb-types.ts';

export class KbRequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'KbRequestError';
    this.status = status;
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
};

async function kbRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {method = 'GET', body, signal} = options;
  const needsJsonHeader = method !== 'GET';
  const payload = body !== undefined ? JSON.stringify(body) : method === 'POST' ? '{}' : undefined;
  const response = await fetch(`/api/kb${path}`, {
    method,
    signal,
    ...(needsJsonHeader ? {headers: {'Content-Type': 'application/json'}} : {}),
    ...(payload !== undefined ? {body: payload} : {}),
  });

  if (response.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('trade-kit-session-expired'));
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const serverMessage =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : '';
    throw new KbRequestError(response.status, serverMessage || '知识库操作未完成，请稍后重试。');
  }
  return data as T;
}

function companyQuery(companyId: string): string {
  return `?companyId=${encodeURIComponent(companyId)}`;
}

export function fetchKbWorkspace(companyId: string, signal?: AbortSignal): Promise<KbWorkspaceResponse> {
  return kbRequest<KbWorkspaceResponse>(`/workspace${companyQuery(companyId)}`, {signal});
}

export function patchKbCompanyConfig(
  companyId: string,
  patch: KbCompanyConfigPatch,
  signal?: AbortSignal,
): Promise<{company: KbCompanyConfig}> {
  return kbRequest<{company: KbCompanyConfig}>(`/company${companyQuery(companyId)}`, {
    method: 'PATCH',
    body: patch,
    signal,
  });
}

export function createKbEntry(
  companyId: string,
  input: KbEntryWriteInput,
  signal?: AbortSignal,
): Promise<{entry: KbEntry; company: KbCompanyConfig}> {
  return kbRequest<{entry: KbEntry; company: KbCompanyConfig}>(`/entries${companyQuery(companyId)}`, {
    method: 'POST',
    body: input,
    signal,
  });
}

export function updateKbEntry(
  companyId: string,
  entryId: string,
  patch: Partial<KbEntryWriteInput>,
  signal?: AbortSignal,
): Promise<{entry: KbEntry; company: KbCompanyConfig}> {
  return kbRequest<{entry: KbEntry; company: KbCompanyConfig}>(
    `/entries/${encodeURIComponent(entryId)}${companyQuery(companyId)}`,
    {
      method: 'PATCH',
      body: patch,
      signal,
    },
  );
}

export function deleteKbEntry(
  companyId: string,
  entryId: string,
  signal?: AbortSignal,
): Promise<{ok: true; company: KbCompanyConfig}> {
  return kbRequest<{ok: true; company: KbCompanyConfig}>(
    `/entries/${encodeURIComponent(entryId)}${companyQuery(companyId)}`,
    {
      method: 'DELETE',
      signal,
    },
  );
}

export function createKbQuote(
  companyId: string,
  input: KbQuoteWriteInput,
  signal?: AbortSignal,
): Promise<{quote: KbQuoteRow; company: KbCompanyConfig}> {
  return kbRequest<{quote: KbQuoteRow; company: KbCompanyConfig}>(`/quotes${companyQuery(companyId)}`, {
    method: 'POST',
    body: input,
    signal,
  });
}

export function updateKbQuote(
  companyId: string,
  quoteId: string,
  patch: Partial<KbQuoteWriteInput>,
  signal?: AbortSignal,
): Promise<{quote: KbQuoteRow; company: KbCompanyConfig}> {
  return kbRequest<{quote: KbQuoteRow; company: KbCompanyConfig}>(
    `/quotes/${encodeURIComponent(quoteId)}${companyQuery(companyId)}`,
    {
      method: 'PATCH',
      body: patch,
      signal,
    },
  );
}

export function deleteKbQuote(
  companyId: string,
  quoteId: string,
  signal?: AbortSignal,
): Promise<{ok: true; company: KbCompanyConfig}> {
  return kbRequest<{ok: true; company: KbCompanyConfig}>(
    `/quotes/${encodeURIComponent(quoteId)}${companyQuery(companyId)}`,
    {
      method: 'DELETE',
      signal,
    },
  );
}

export function createKbAsset(
  companyId: string,
  input: KbAssetWriteInput,
  signal?: AbortSignal,
): Promise<{asset: KbAsset; company: KbCompanyConfig}> {
  return kbRequest<{asset: KbAsset; company: KbCompanyConfig}>(`/assets${companyQuery(companyId)}`, {
    method: 'POST',
    body: input,
    signal,
  });
}

export function createKbAssetsBatch(
  companyId: string,
  assets: KbAssetWriteInput[],
  signal?: AbortSignal,
): Promise<{assets: KbAsset[]; company: KbCompanyConfig}> {
  return kbRequest<{assets: KbAsset[]; company: KbCompanyConfig}>(`/assets/batch${companyQuery(companyId)}`, {
    method: 'POST',
    body: {assets},
    signal,
  });
}

export function updateKbAsset(
  companyId: string,
  assetId: string,
  patch: Partial<KbAssetWriteInput>,
  signal?: AbortSignal,
): Promise<{asset: KbAsset; company: KbCompanyConfig}> {
  return kbRequest<{asset: KbAsset; company: KbCompanyConfig}>(
    `/assets/${encodeURIComponent(assetId)}${companyQuery(companyId)}`,
    {
      method: 'PATCH',
      body: patch,
      signal,
    },
  );
}

export function deleteKbAsset(
  companyId: string,
  assetId: string,
  signal?: AbortSignal,
): Promise<{ok: true; company: KbCompanyConfig}> {
  return kbRequest<{ok: true; company: KbCompanyConfig}>(
    `/assets/${encodeURIComponent(assetId)}${companyQuery(companyId)}`,
    {
      method: 'DELETE',
      signal,
    },
  );
}

export function previewKbImport(
  payload: KbImportPreviewRequest,
  signal?: AbortSignal,
): Promise<{run: KbImportRun}> {
  return kbRequest<{run: KbImportRun}>('/imports/preview', {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function applyKbImport(
  runId: string,
  payload: KbImportApplyRequest,
  signal?: AbortSignal,
): Promise<{run: KbImportRun; workspace: KbWorkspaceResponse}> {
  return kbRequest<{run: KbImportRun; workspace: KbWorkspaceResponse}>(
    `/imports/${encodeURIComponent(runId)}/apply`,
    {
      method: 'POST',
      body: payload,
      signal,
    },
  );
}

export function discardKbImport(
  runId: string,
  signal?: AbortSignal,
): Promise<{run: KbImportRun}> {
  return kbRequest<{run: KbImportRun}>(`/imports/${encodeURIComponent(runId)}/discard`, {
    method: 'POST',
    signal,
  });
}

export function exportKbBundle(companyId: string, signal?: AbortSignal): Promise<KbExportBundle> {
  return kbRequest<KbExportBundle>(`/export${companyQuery(companyId)}`, {signal});
}

export function uploadKbImageAsset(
  companyId: string,
  payload: KbAssetImageUploadRequest,
  signal?: AbortSignal,
): Promise<KbAssetImageUploadResponse> {
  return kbRequest<KbAssetImageUploadResponse>(`/assets/upload${companyQuery(companyId)}`, {
    method: 'POST',
    body: {...payload, companyId},
    signal,
  });
}

export function syncKbProducts(
  companyId: string,
  signal?: AbortSignal,
): Promise<KbProductSyncResponse> {
  return kbRequest<KbProductSyncResponse>(`/sync-products${companyQuery(companyId)}`, {
    method: 'POST',
    body: {companyId},
    signal,
  });
}

export function runKbRecallTest(
  payload: KbRecallTestRequest,
  signal?: AbortSignal,
): Promise<KbRecallTestResponse> {
  return kbRequest<KbRecallTestResponse>('/recall-test', {
    method: 'POST',
    body: payload,
    signal,
  });
}

export type QuotePreviewResult = {
  usd: number | null;
  formattedUsd: string;
  formulaLabel: string;
};

export function computeQuotePreviewUsd(
  input: {
    costPrice: number | null;
    costCurrency: string;
    formulaMode: KbFormulaMode;
    category?: string;
  },
  pricing: KbPricingConfig,
): QuotePreviewResult {
  const decimals = Math.max(0, Math.min(12, Math.round(pricing.decimalPlaces || 0)));
  if (input.costPrice === null || !Number.isFinite(input.costPrice) || input.costPrice < 0) {
    return {usd: null, formattedUsd: '—', formulaLabel: '未填成本价'};
  }

  const currency = (input.costCurrency || 'CNY').trim().toUpperCase();
  const cost = new Decimal(input.costPrice);
  const fx = Number.isFinite(pricing.fxRate) && pricing.fxRate > 0 ? new Decimal(pricing.fxRate) : null;
  const markup = Number.isFinite(pricing.defaultMarkupRate) ? new Decimal(pricing.defaultMarkupRate) : new Decimal(0);

  const normalizedCategory = (input.category || '').trim().toLowerCase();
  const isDirectFxCategory =
    normalizedCategory.length > 0 &&
    pricing.directFxCategories.some(item => {
      const needle = item.trim().toLowerCase();
      return needle.length > 0 && normalizedCategory.includes(needle);
    });
  const effectiveMode: KbFormulaMode =
    input.formulaMode === 'markup' && isDirectFxCategory ? 'direct_fx' : input.formulaMode;

  if (effectiveMode === 'fixed_usd') {
    const rounded = cost.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
    return {
      usd: rounded.toNumber(),
      formattedUsd: `$${rounded.toFixed(decimals)}`,
      formulaLabel: '固定美元价',
    };
  }

  const baseUsd = currency === 'USD' ? cost : fx ? cost.div(fx) : null;
  if (!baseUsd) {
    return {usd: null, formattedUsd: '—', formulaLabel: '请先设置有效汇率'};
  }

  if (effectiveMode === 'direct_fx') {
    const rounded = baseUsd.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
    return {
      usd: rounded.toNumber(),
      formattedUsd: `$${rounded.toFixed(decimals)}`,
      formulaLabel: currency === 'USD' ? '美元直报' : `成本 ÷ ${pricing.fxRate}`,
    };
  }

  const withMarkup = baseUsd.mul(new Decimal(1).plus(markup));
  const rounded = withMarkup.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
  const pct = markup.mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString();
  return {
    usd: rounded.toNumber(),
    formattedUsd: `$${rounded.toFixed(decimals)}`,
    formulaLabel: currency === 'USD' ? `美元成本 × (1 + ${pct}%)` : `成本 ÷ ${pricing.fxRate} × (1 + ${pct}%)`,
  };
}
