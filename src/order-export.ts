import {quoteIssues, type DocType, type Quote} from './domain.ts';
import {docTypes, documentView, orderDocumentTypes} from './documents.ts';
import {generatePdf, retryPdfJob, PdfJobError} from './pdf-client.ts';
import {ensureTranslation} from './translation-client.ts';
import {englishIdentityProblem, type TranslationLanguage} from './localization.ts';

// Only documents that go into the download count; without Vietnamese the contract stays out.
export const allDocumentIssues = (q: Quote, language: TranslationLanguage = 'vi') => orderDocumentTypes(q).filter(view => language === 'vi' || view !== 'contract').flatMap(view => quoteIssues(documentView(q, view)).map(issue => ({view, issue})));
export const exportDocuments = docTypes.flatMap(view => (view === 'contract' ? ['vi'] : ['zh', 'vi']).map(language => ({view, language})));
// Chinese and Vietnamese by default. With English, Spanish, German or French the archive holds
// Chinese and that language, without the contract (it exists only as Chinese–Vietnamese).
export const orderExportDocuments = (q: Quote, language: TranslationLanguage = 'vi') => (language === 'vi' ? exportDocuments
  : docTypes.filter(view => view !== 'contract').flatMap(view => ['zh', language].map(l => ({view, language: l}))))
  .filter(({view}) => orderDocumentTypes(q).includes(view));

const failedJobs = new Map<string, string>();

export async function buildOrderArchive(q: Quote, progress: (done: number) => void, deps = {generatePdf, retryPdfJob, ensureTranslation, fetch: (url: string) => globalThis.fetch(url)}, language: TranslationLanguage = 'vi') {
  if (allDocumentIssues(q, language).length) throw new Error('请先填写单据中缺少的内容。');
  const problem = englishIdentityProblem(q, language); if (problem) throw new Error(problem);
  const loc = await deps.ensureTranslation(q, language);
  const translated = {id: loc.id, version: loc.version, ...(language === 'vi' ? {} : {language})};
  const documents = orderExportDocuments(q, language);
  const files: Record<string, Uint8Array> = {};
  let next = 0, done = 0, failure: unknown;
  async function worker() {
    while (!failure && next < documents.length) {
      const {view, language} = documents[next++];
      const key = JSON.stringify([q.id, q.revision, view, language, language !== 'zh' ? [loc.id, loc.version] : null]);
      try {
        const job = failedJobs.get(key);
        const pdf = job ? await deps.retryPdfJob(job) : await deps.generatePdf(q, undefined, language !== 'zh' ? translated : undefined, view as DocType);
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
