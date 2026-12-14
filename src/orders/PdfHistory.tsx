import {readableError} from '../shared/ui-errors';
import {useEffect, useState} from 'react';
import {getPdfHistory, type PdfResult} from '../shared/pdf-client';
export function PdfFile({pdf}: {pdf: PdfResult}) {
  return <><div className="pdf-actions"><div><strong>{pdf.language==='vi'?'越南语':'中文'} PDF · {pdf.pageCount} 页</strong><p>{pdf.createdAt ? new Date(pdf.createdAt).toLocaleString('zh-CN') : '生成时间未记录'} · 下载对应此份文件。</p></div><div className="row-actions"><a className="btn" href={pdf.url} target="_blank" rel="noreferrer">打开 PDF 原文件</a><a className="btn primary" href={pdf.downloadUrl} download={pdf.filename}>下载{pdf.language==='vi'?'越南语':'中文'} PDF</a></div></div><div className="pdf-meta">{pdf.filename}</div>{pdf.warnings.map(w => <p className="pdf-notice" key={w}>{w}</p>)}<div className="pdf-pages">{pdf.pages.map((p,i) => <figure key={p.url}><figcaption>第 {i+1} / {pdf.pageCount} 页</figcaption><a href={`${pdf.url}#page=${i+1}`} target="_blank" rel="noreferrer"><img src={p.url} width={p.width} height={p.height} alt={`历史 PDF 第 ${i+1} 页`} /></a></figure>)}</div></>;
}
export function PdfHistory({quoteId, refresh = ''}: {quoteId: string; refresh?: string}) {
  const [files, setFiles] = useState<PdfResult[]>([]); const [selected, setSelected] = useState<string>(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(true); const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true; setBusy(true); setError('');
    getPdfHistory(quoteId).then(exports => { if (active) setFiles(exports); }).catch(e => { if (active) setError(e instanceof Error ? e.message : '无法读取历史文件'); }).finally(() => {if(active)setBusy(false);});
    return () => {active=false;};
  }, [quoteId, refresh, attempt]);
  const pdf = files.find(f => f.id === selected);
  return <section className="pdf-history"><h2>已生成的 PDF</h2><p>选择文件可查看原来版本。此处不会重新生成报价。</p>{busy && <p role="status">正在读取历史文件…</p>}{error && <div role="alert"><p>{readableError(error,'暂时无法读取历史 PDF，请重试。')}</p><button className="btn" onClick={() => setAttempt(x=>x+1)}>重试读取</button></div>}{!busy && !error && !files.length && <p>还没有生成过 PDF。</p>}<div className="history-list">{files.map(f => <div className={`history-row ${selected === f.id ? 'selected' : ''}`} key={f.id}><div><strong>{f.language==='vi'?'越南语':'中文'} · {f.pageCount} 页</strong><small>{f.createdAt ? new Date(f.createdAt).toLocaleString('zh-CN') : '生成时间未记录'} · {f.filename}</small></div><div className="row-actions"><button className="btn" onClick={() => setSelected(selected === f.id ? '' : f.id)}>{selected === f.id ? '收起预览' : '查看此版本'}</button><a className="btn" href={f.downloadUrl} download={f.filename}>下载</a></div></div>)}</div>{pdf && <div className="pdf-workspace"><PdfFile pdf={pdf} /></div>}</section>;
}
