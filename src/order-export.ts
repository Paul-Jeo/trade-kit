import {quoteIssues, type Quote} from './domain.ts';
import {docTypes, documentView, orderDocumentTypes} from './documents.ts';
import {generatePdf, retryPdfJob, PdfJobError} from './pdf-client.ts';
import {ensureTranslation} from './translation-client.ts';
import {englishIdentityProblem, type TranslationLanguage} from './localization.ts';
import {supportsDocumentTranslation} from './order-preview.ts';

export const exportDocuments = docTypes.flatMap(view => (view === 'contract' ? ['vi'] : ['zh', 'vi']).map(language => ({view, language})));
// Export Chinese and the requested language. Classic documents use Vietnamese when
// the requested translation is unavailable. A contract only needs one bilingual PDF, and
// is left out when it cannot pair Chinese with the requested language (a classic contract).
export function orderExportDocuments(q: Quote, language: TranslationLanguage = 'vi') {
  const views = orderDocumentTypes(q);
  return exportDocuments
    .filter(({view}) => views.includes(view) && (language === 'vi' || view !== 'contract' || supportsDocumentTranslation(q, view, language)))
    .map(({view, language: base}) => ({view, language: base === 'zh' ? 'zh' : supportsDocumentTranslation(q, view, language) ? language : 'vi'} as const));
}
export const allDocumentIssues = (q: Quote, language: TranslationLanguage = 'vi') =>
  [...new Set(orderExportDocuments(q, language).map(d => d.view))]
    .flatMap(view => quoteIssues(documentView(q, view)).map(issue => ({view, issue})));

const failedJobs = new Map<string, string>();

export async function buildOrderArchive(q: Quote, progress: (done: number) => void, deps = {generatePdf, retryPdfJob, ensureTranslation, fetch: (url: string) => globalThis.fetch(url)}, language: TranslationLanguage = 'vi') {
  if (allDocumentIssues(q, language).length) throw new Error('请先填写单据中缺少的内容。');
  const documents = orderExportDocuments(q, language);
  const translations = new Map<TranslationLanguage, Awaited<ReturnType<typeof ensureTranslation>>>();
  const languages = new Set(documents.flatMap(d => d.language === 'zh' ? [] : [d.language]));
  for (const target of languages) {
    const problem = englishIdentityProblem(q, target); if (problem) throw new Error(problem);
    const includesContract = documents.some(d => d.language === target && d.view === 'contract');
    translations.set(target, await deps.ensureTranslation(q, target, includesContract));
  }
  const files: Record<string, Uint8Array> = {};
  let next = 0, done = 0, failure: unknown;
  async function worker() {
    while (!failure && next < documents.length) {
      const {view, language} = documents[next++];
      const loc = language === 'zh' ? undefined : translations.get(language);
      const translated = loc && {id: loc.id, version: loc.version, ...(language === 'zh' || language === 'vi' ? {} : {language})};
      const key = JSON.stringify([q.id, q.revision, view, language, translated]);
      try {
        const job = failedJobs.get(key);
        const pdf = job ? await deps.retryPdfJob(job) : await deps.generatePdf(q, undefined, translated, view);
        failedJobs.delete(key);
        const response = await deps.fetch(pdf.downloadUrl);
        if (!response.ok) throw new Error('单据下载没有完成，请重试。');
        files[pdf.filename] = new Uint8Array(await response.arrayBuffer());
        progress(++done);
      } catch (e) { if (e instanceof PdfJobError) failedJobs.set(key, e.jobId); failure = e; }
    }
  }
  await Promise.all(Array.from({length: 3}, worker));
  if (failure) throw failure;
  if (Object.keys(files).length !== documents.length) throw new Error('单据没有全部准备好，请重试。');
  const {zipSync} = await import('fflate');
  return zipSync(files, {level: 0});
}
