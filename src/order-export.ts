import {quoteIssues, type DocType, type Quote} from './domain.ts';
import {docTypes, documentView, orderDocumentTypes} from './documents.ts';
import {generatePdf, retryPdfJob, PdfJobError} from './pdf-client.ts';
import {ensureTranslation} from './translation-client.ts';

export const allDocumentIssues = (q: Quote) => orderDocumentTypes(q).flatMap(view => quoteIssues(documentView(q, view)).map(issue => ({view, issue})));
export const exportDocuments = docTypes.flatMap(view => (view === 'contract' ? ['vi'] : ['zh', 'vi']).map(language => ({view, language})));

export const orderExportDocuments = (q: Quote) => exportDocuments.filter(({view}) => orderDocumentTypes(q).includes(view));

const failedJobs = new Map<string, string>();

export async function buildOrderArchive(q: Quote, progress: (done: number) => void, deps = {generatePdf, retryPdfJob, ensureTranslation, fetch: (url: string) => globalThis.fetch(url)}) {
  if (allDocumentIssues(q).length) throw new Error('请先填写单据中缺少的内容。');
  const loc = await deps.ensureTranslation(q);
  const documents = orderExportDocuments(q);
  const files: Record<string, Uint8Array> = {};
  let next = 0, done = 0, failure: unknown;
  async function worker() {
    while (!failure && next < documents.length) {
      const {view, language} = documents[next++];
      const key = JSON.stringify([q.id, q.revision, view, language, language === 'vi' ? [loc.id, loc.version] : null]);
      try {
        const job = failedJobs.get(key);
        const pdf = job ? await deps.retryPdfJob(job) : await deps.generatePdf(q, undefined, language === 'vi' ? {id: loc.id, version: loc.version} : undefined, view as DocType);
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
