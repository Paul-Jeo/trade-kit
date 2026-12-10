import {customTemplateFor, docTypes, factoryTemplates, isPresetTemplateId} from './company-templates.ts';
import {layoutLanguages} from './companies.ts';
import {companyDocumentLayout} from './documents.ts';
import {docTypeNames, type CompanyTemplate, type DocType, type Language} from './domain.ts';

export type PreviewPageImage = {width: number; height: number; src: string};

const shortDocNames: Record<DocType, string> = {
  quotation: '报价单',
  proforma: 'PI',
  commercial: 'CI',
  packing: '装箱单',
  contract: '合同',
};

const staticFactoryDocs = new Set([
  'factory-grid:quotation',
  'factory-grid:proforma',
  'factory-grid:commercial',
  'factory-grid:packing',
  'factory-pi:quotation',
  'factory-pi:proforma',
  'factory-pi:commercial',
  'factory-pi:packing',
  'factory-spec:quotation',
]);

export function templatePrimaryDoc(template: CompanyTemplate): DocType {
  const first = template.customTemplate?.docTypes?.[0];
  return first && docTypes.includes(first) ? first : 'quotation';
}

export function templateKindLabel(template: CompanyTemplate): string {
  const custom = template.customTemplate;
  if (custom) {
    if (custom.sourceKind === 'imported-xlsx') return 'Excel 导入';
    if (custom.sourceKind === 'imported-docx') return 'Word 导入';
    if (custom.sourceKind === 'imported-pdf') return 'PDF 导入';
    if (custom.sourceKind === 'imported-image') return '图片导入';
    if (custom.builtinId && Object.hasOwn(factoryTemplates, custom.builtinId)) return '工厂模板';
  }
  return template.layout === 'dongming' ? '东明经典' : '正式标准';
}

export function templateDocSummary(template: CompanyTemplate): string {
  const custom = template.customTemplate;
  if (custom?.docTypes?.length) {
    return custom.docTypes.map(type => shortDocNames[type]).join(' · ');
  }
  return '全套 5 份单据';
}

export function templateAccentApplicable(template: CompanyTemplate): boolean {
  return template.customTemplate?.engine !== 'xlsx';
}

export function templateHasFallbackDocs(template: CompanyTemplate): boolean {
  if (!template.customTemplate) return true;
  return docTypes.some(type => !customTemplateFor(template, type));
}

export function templateLayoutControlsApplicable(template: CompanyTemplate): {
  fallbackLayout: boolean;
  typography: boolean;
  typographyFallbackOnly: boolean;
  fallbackAccent: boolean;
  paper: boolean;
  bilingual: boolean;
  columns: boolean;
} {
  const custom = template.customTemplate;
  if (!custom) {
    return {
      fallbackLayout: true,
      typography: true,
      typographyFallbackOnly: false,
      fallbackAccent: false,
      paper: true,
      bilingual: false,
      columns: true,
    };
  }
  const hasFallback = templateHasFallbackDocs(template);
  if (custom.engine === 'xlsx') {
    return {
      fallbackLayout: hasFallback,
      typography: hasFallback,
      typographyFallbackOnly: hasFallback,
      fallbackAccent: hasFallback,
      paper: true,
      bilingual: false,
      columns: false,
    };
  }
  return {
    fallbackLayout: hasFallback,
    typography: true,
    typographyFallbackOnly: false,
    fallbackAccent: false,
    paper: true,
    bilingual: true,
    columns: false,
  };
}

export function templateDefaultLanguage(template: CompanyTemplate, docType: DocType): Language {
  if (docType === 'contract') return 'vi';
  const languages = layoutLanguages(companyDocumentLayout(template, docType) === 'dongming' ? 'dongming' : 'formal');
  return languages.includes(template.language) ? template.language : languages[0];
}

export function templateAvailableLanguages(template: CompanyTemplate, docType: DocType): Language[] {
  if (docType === 'contract') return ['vi'];
  return layoutLanguages(companyDocumentLayout(template, docType) === 'dongming' ? 'dongming' : 'formal');
}

/**
 * Returns a fast, static or persisted cover URL for a template & docType when available.
 * Returns undefined only for legacy imported templates that have neither a builtinId nor a saved coverImageId.
 */
export function templateCoverUrl(
  template: CompanyTemplate,
  docType: DocType = templatePrimaryDoc(template),
  size: 'thumb' | 'large' = 'thumb',
): string | undefined {
  const custom = customTemplateFor(template, docType);
  if (custom) {
    if (custom.builtinId && staticFactoryDocs.has(`${custom.builtinId}:${docType}`)) {
      return `/templates/${custom.builtinId}-${docType}${size === 'large' ? '-large' : ''}.png`;
    }
    if (custom.coverImageId && docType === templatePrimaryDoc(template)) {
      return `/api/assets/${custom.coverImageId}/${size === 'large' ? 'original' : 'preview'}`;
    }
    return undefined;
  }
  const base = template.layout === 'dongming' ? 'dongming' : 'formal';
  return `/templates/${base}-${docType}${size === 'large' ? '-large' : ''}.png`;
}

/**
 * Whether the lightbox can immediately display a static high-res image without waiting on backend rendering.
 * Only curated 1-page builtin presets use static lightbox sheets; imported/company templates always fetch
 * paginated live previews so multi-page templates and saved edits are never truncated or stale.
 */
export function canUseStaticLightbox(template: CompanyTemplate, docType: DocType, language: Language): boolean {
  if (!isPresetTemplateId(template.id)) return false;
  const custom = customTemplateFor(template, docType);
  const defaultLang = docType === 'contract' ? 'vi' : (custom ? 'zh' : template.layout === 'dongming' ? 'vi' : 'zh');
  return language === defaultLang && Boolean(templateCoverUrl(template, docType, 'large'));
}

export function templateDocDisplayName(docType: DocType): string {
  return docTypeNames[docType];
}

// Bounded in-memory cache for rendered preview images so reopening modals or switching tabs stays instant.
const previewCache = new Map<string, PreviewPageImage[]>();
const PREVIEW_CACHE_MAX = 24;

export function getCachedPreviewImages(key: string): PreviewPageImage[] | undefined {
  const hit = previewCache.get(key);
  if (!hit) return undefined;
  // Refresh LRU order
  previewCache.delete(key);
  previewCache.set(key, hit);
  return hit;
}

export function setCachedPreviewImages(key: string, pages: PreviewPageImage[]) {
  if (previewCache.has(key)) previewCache.delete(key);
  previewCache.set(key, pages);
  while (previewCache.size > PREVIEW_CACHE_MAX) {
    const oldest = previewCache.keys().next().value;
    if (oldest !== undefined) previewCache.delete(oldest);
  }
}

export async function fetchTemplatePreviewImages(
  template: CompanyTemplate,
  docType: DocType,
  language: Language,
  signal: AbortSignal,
): Promise<PreviewPageImage[]> {
  const key = JSON.stringify({template, docType, language});
  const cached = getCachedPreviewImages(key);
  if (cached) return cached;
  const response = await fetch('/api/template-preview', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({template, docType, language, format: 'images'}),
    signal,
  });
  if (!response.ok) {
    let message = '示例预览没有生成，请重试。';
    try {
      const detail = await response.json();
      if (typeof detail?.error === 'string' && detail.error.trim()) message = detail.error;
    } catch { /* ignore */ }
    throw new Error(message);
  }
  const body = await response.json() as {pages?: PreviewPageImage[]};
  if (!Array.isArray(body?.pages) || !body.pages.length) {
    throw new Error('示例预览没有生成，请重试。');
  }
  setCachedPreviewImages(key, body.pages);
  return body.pages;
}

export async function fetchTemplatePreviewPdf(
  template: CompanyTemplate,
  docType: DocType,
  language: Language,
  signal: AbortSignal,
): Promise<Blob> {
  const response = await fetch('/api/template-preview', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({template, docType, language, format: 'pdf'}),
    signal,
  });
  if (!response.ok) {
    let message = '示例 PDF 没有生成，请重试。';
    try {
      const detail = await response.json();
      if (typeof detail?.error === 'string' && detail.error.trim()) message = detail.error;
    } catch { /* ignore */ }
    throw new Error(message);
  }
  return response.blob();
}
