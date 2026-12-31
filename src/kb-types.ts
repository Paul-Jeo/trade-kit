export type KbEntryKind = "rule" | "fact";
export type KbEntryStatus = "active" | "deprecated";
export type KbFormulaMode = "markup" | "direct_fx" | "fixed_usd";
export type KbStockStatus = "in_stock" | "check_required" | "restricted" | "out";
export type KbAssetPolicy = "allow" | "forbidden";
export type KbMaterialScope = "company" | "role";
export type KbMaterialMetadata = {
  materialScope?: KbMaterialScope;
  tags?: string[];
};

export function normalizeKbAssetPolicy(value: unknown): KbAssetPolicy {
  return value === "allow" ? "allow" : "forbidden";
}

export function normalizeKbAssetPath(raw: string): string {
  const trimmed = raw.trim().replaceAll("\\", "/");
  if (!trimmed) return "";
  const isUnc = trimmed.startsWith("//");
  const body = isUnc
    ? trimmed.replace(/^\/+/, "").replace(/\/{2,}/g, "/").replace(/\/+$/, "")
    : trimmed.replace(/\/{2,}/g, "/").replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  if (!body || body === ".") return "";
  return isUnc ? `//${body}` : body;
}

export function kbAssetPathKey(pathOrName: string): string {
  return normalizeKbAssetPath(pathOrName).toLowerCase();
}
export type KbImportRunStatus = "draft" | "applied" | "discarded";

export type KbMarkupTier = {
  label: string;
  minQty?: number;
  markupRate: number;
};

export type KbPricingConfig = {
  fxRate: number;
  defaultMarkupRate: number;
  decimalPlaces: number;
  defaultIncoterms: string;
  directFxCategories: string[];
  markupTiers: KbMarkupTier[];
};

export type KbGuardConfig = {
  colleagueWindowHours: number;
  expectedSenders: string[];
  colleagueNames: string[];
  maxWordsPerMessage: number | null;
  banTerms: string[];
};

export type KbCompanyConfig = {
  companyId: string;
  revision: number;
  prefixHash: string;
  pricingConfig: KbPricingConfig;
  guardConfig: KbGuardConfig;
  updatedAt: string;
};

export type KbEntry = KbMaterialMetadata & {
  id: string;
  companyId: string;
  kind: KbEntryKind;
  topic: string;
  title: string;
  content: string;
  searchAliases: string;
  priority: number;
  status: KbEntryStatus;
  sourceRef: string;
  updatedAt: string;
};

export type KbQuoteRow = KbMaterialMetadata & {
  id: string;
  companyId: string;
  productId: string | null;
  brand: string;
  model: string;
  spec: string;
  category: string;
  unit: string;
  costPrice: number | null;
  costCurrency: string;
  formulaMode: KbFormulaMode;
  stockStatus: KbStockStatus;
  restrictions: string;
  sourceRef: string;
  searchAliases: string;
  updatedAt: string;
};

export type KbComputedQuote = {
  rowId: string;
  brand: string;
  model: string;
  spec: string;
  category: string;
  unit: string;
  stockStatus: KbStockStatus;
  restrictions: string;
  sourceRef: string;
  computedUsd: number | null;
  formulaText: string;
  internalFormula?: string;
  markupRate: number | null;
  restrictedWarning: string;
};

export type KbAsset = KbMaterialMetadata & {
  id: string;
  companyId: string;
  assetHash?: string | null;
  previewUrl?: string;
  originalUrl?: string;
  filename: string;
  relativePath: string;
  title: string;
  useCase: string;
  sendPolicy: KbAssetPolicy;
  cautionNote: string;
  updatedAt: string;
};

export type KbRecallTestRequest = {
  companyId: string;
  queryText: string;
  tags?: string[];
  limit?: number;
};

export type KbRecallTestDiagnostics = {
  blockedForbiddenAssets: number;
  blockedDeprecatedEntries: number;
  blockedInternalRules: number;
  redactedFactCount: number;
  redactedTerms: string[];
};

export type KbRecallTestResponse = {
  elapsedMs: number;
  facts: KbEntry[];
  quotes: KbComputedQuote[];
  assets: KbAsset[];
  diagnostics?: KbRecallTestDiagnostics;
};

export type KbAssetImageUploadRequest = KbMaterialMetadata & {
  filename: string;
  relativePath?: string;
  dataUrl: string;
  title?: string;
  useCase?: string;
  sendPolicy?: KbAssetPolicy;
  cautionNote?: string;
};

export type KbAssetImageUploadResponse = {
  asset: KbAsset;
  storedBinary: boolean;
  company: KbCompanyConfig;
};

export type KbProductSyncResponse = {
  insertedQuotes: number;
  updatedQuotes: number;
  unchangedQuotes: number;
  skippedManual: number;
  skippedDisabled: number;
  skippedUnassigned: number;
  skippedOtherCompany: number;
  syncedAssets: number;
  unchangedAssets: number;
  revisionBumped: boolean;
  isMultiCompany: boolean;
  company: KbCompanyConfig;
};

export type KbEntryDiffOp =
  | {
      opId: string;
      action: "add";
      kind: KbEntryKind;
      topic: string;
      title: string;
      content: string;
      searchAliases: string;
      priority: number;
      sourceRef: string;
    }
  | {
      opId: string;
      action: "update";
      entryId: string;
      kind: KbEntryKind;
      topic: string;
      title: string;
      content: string;
      searchAliases: string;
      priority: number;
      sourceRef: string;
      previousTitle: string;
      previousContent: string;
    }
  | {
      opId: string;
      action: "deprecate";
      entryId: string;
      kind: KbEntryKind;
      title: string;
      reason: string;
      sourceRef: string;
    };

export type KbQuoteDiffOp = {
  opId: string;
  action: "upsert";
  existingRowId?: string;
  brand: string;
  model: string;
  spec: string;
  category: string;
  unit: string;
  costPrice: number | null;
  costCurrency: string;
  formulaMode: KbFormulaMode;
  stockStatus: KbStockStatus;
  restrictions: string;
  sourceRef: string;
  searchAliases: string;
  previousCostPrice?: number | null;
};

export type KbAssetDiffOp = {
  opId: string;
  action: "upsert";
  existingAssetId?: string;
  filename: string;
  relativePath: string;
  title: string;
  useCase: string;
  sendPolicy: KbAssetPolicy;
  cautionNote: string;
};

export type KbConflictWarning = {
  id: string;
  severity: "warning" | "high";
  kind: "rule_conflict" | "price_change" | "forbidden_asset" | "parse_warning";
  message: string;
  sourceRef: string;
  relatedOpId?: string;
};

export type KbImportDiff = {
  entries: KbEntryDiffOp[];
  quotes: KbQuoteDiffOp[];
  assets: KbAssetDiffOp[];
  pricingConfigPatch?: Partial<KbPricingConfig>;
  guardConfigPatch?: Partial<KbGuardConfig>;
};

export type KbImportFileMeta = {
  relativePath: string;
  filename: string;
  sha256: string;
  sizeBytes: number;
  kind: "document" | "table" | "asset" | "skipped";
  status: "parsed" | "unchanged" | "skipped" | "failed";
  note?: string;
};

export type KbImportRun = {
  id: string;
  companyId: string;
  sourceFiles: KbImportFileMeta[];
  status: KbImportRunStatus;
  proposedDiff: KbImportDiff;
  conflicts: KbConflictWarning[];
  createdAt: string;
  appliedAt: string | null;
};

export type KbWorkspaceResponse = {
  company: KbCompanyConfig;
  entries: KbEntry[];
  quotes: KbQuoteRow[];
  assets: KbAsset[];
  recentImports: KbImportRun[];
  skill: {
    version: string;
    coreStrategyCount: number;
    deepCardCount: number;
    prefixMode: "inline" | "indexed";
    estimatedPrefixTokens: number;
    prefixBudgetTokens: number;
  };
};

export type KbEntryWriteInput = KbMaterialMetadata & {
  kind: KbEntryKind;
  topic: string;
  title: string;
  content: string;
  searchAliases?: string;
  priority?: number;
  status?: KbEntryStatus;
  sourceRef?: string;
};

export type KbQuoteWriteInput = KbMaterialMetadata & {
  productId?: string | null;
  brand: string;
  model: string;
  spec?: string;
  category?: string;
  unit?: string;
  costPrice?: number | null;
  costCurrency?: string;
  formulaMode?: KbFormulaMode;
  stockStatus?: KbStockStatus;
  restrictions?: string;
  sourceRef?: string;
  searchAliases?: string;
};

export type KbAssetWriteInput = KbMaterialMetadata & {
  assetHash?: string | null;
  filename: string;
  relativePath?: string;
  title?: string;
  useCase?: string;
  sendPolicy: KbAssetPolicy;
  cautionNote?: string;
};

export type KbCompanyConfigPatch = {
  pricingConfig?: Partial<KbPricingConfig>;
  guardConfig?: Partial<KbGuardConfig>;
};

export type KbImportFilePayload = {
  relativePath: string;
  filename: string;
  mime?: string;
  sizeBytes: number;
  sha256?: string;
  textContent?: string;
  base64Content?: string;
  assetOnly?: boolean;
};

export type KbImportPreviewRequest = {
  companyId: string;
  files: KbImportFilePayload[];
  useAiDistill?: boolean;
};

export type KbImportApplyRequest = {
  acceptedOpIds: string[];
  applyConfigPatches?: boolean;
};

export type KbExportBundle = {
  exportedAt: string;
  companyId: string;
  revision: number;
  files: Array<{
    relativePath: string;
    content: string;
  }>;
};

export const KB_FORBIDDEN_PATH_PATTERN =
  /(禁用|禁止外发|禁发|仅内部留档|内部留档|仅限内部|严禁外发|不可外发|勿发客户|机密|forbidden|internal[-_\s]?only|do[-_\s]?not[-_\s]?send|confidential)/i;

export const KB_INTERNAL_REDLINE_PATTERN =
  /(底价|成本|毛利|利润|水单|银行|对公账户|出厂价|核价|结算单|internal|cost|margin|bank|swift|factory[-_\s]?price)/i;

export const KB_MAX_ASSET_IMAGE_BYTES = 14 * 1024 * 1024;
export const KB_MAX_BINARY_FILE_BYTES = 6 * 1024 * 1024;
export const KB_MAX_IMPORT_REQUEST_BYTES = 12 * 1024 * 1024;
export const KB_SAFE_IMPORT_BATCH_BYTES = 10 * 1024 * 1024;

export const DEFAULT_KB_PRICING_CONFIG: KbPricingConfig = {
  fxRate: 6.7,
  defaultMarkupRate: 0.015,
  decimalPlaces: 3,
  defaultIncoterms: "FOB China",
  directFxCategories: [],
  markupTiers: [
    { label: "整柜大单", minQty: 700, markupRate: 0.01 },
    { label: "常规中型单", minQty: 150, markupRate: 0.015 },
    { label: "小单试水", minQty: 0, markupRate: 0.02 },
  ],
};

export const DEFAULT_KB_GUARD_CONFIG: KbGuardConfig = {
  colleagueWindowHours: 24,
  expectedSenders: [],
  colleagueNames: [],
  maxWordsPerMessage: null,
  banTerms: [],
};
