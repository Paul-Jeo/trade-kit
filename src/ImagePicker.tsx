import {readableError} from './ui-errors';
import {useEffect,useRef,useState} from 'react';
import {UploadSimple,X} from '@phosphor-icons/react';
import {getImageAsset,readImageFile,type Asset} from './image-client';
export function ImagePicker({value,onChange,label,notify}: {value:string;onChange:(value:string)=>void;label:string;notify?:(message:string)=>void}) {
  const input=useRef<HTMLInputElement>(null);const [preview,setPreview]=useState<{source:string;asset:Asset}|null>(null);const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [expanded,setExpanded]=useState(false);const [attempt,setAttempt]=useState(0);const [previewFailed,setPreviewFailed]=useState(false);const [originalFailed,setOriginalFailed]=useState(false);const [loadedUrl,setLoadedUrl]=useState('');
  const token=useRef(0);const mounted=useRef(true);const change=useRef(onChange);change.current=onChange;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;token.current++;};},[]);
  useEffect(()=>{
    const id=++token.current;setError('');setExpanded(false);setPreviewFailed(false);setOriginalFailed(false);
    if(!value){setPreview(null);setBusy(false);return;}
    setBusy(true);
    void getImageAsset(value).then(asset=>{if(mounted.current&&id===token.current)setPreview({source:value,asset});}).catch(e=>{if(mounted.current&&id===token.current)setError(e instanceof Error?e.message:'图片预览准备失败');}).finally(()=>{if(mounted.current&&id===token.current)setBusy(false);});
  },[value,attempt]);
  async function pick(file?:File) {
    if(!file)return;const id=++token.current;setBusy(true);setError('');
    try {
      const original=await readImageFile(file);if(!mounted.current||id!==token.current)return;
      const asset=await getImageAsset(original);if(!mounted.current||id!==token.current)return;
      setPreview({source:original,asset});change.current(original);
    } catch(e){if(mounted.current&&id===token.current){const message=readableError(e instanceof Error?e.message:'','图片上传失败，请重新选择。');setError(message);notify?.(message);}}
    finally {if(mounted.current&&id===token.current)setBusy(false);}
  }
  const asset=preview?.source===value?preview.asset:null;
  const expectedUrl=asset?new URL(asset.preview.url,window.location.href).href:'';const loaded=!!asset && loadedUrl===expectedUrl;
  return <div className="image-picker"><div className={`image-upload ${value?'has-image':''} ${busy?'image-processing':''}`}><input ref={input} type="file" aria-label={label} accept="image/png,image/jpeg,image/webp" onChange={e=>{void pick(e.target.files?.[0]);e.target.value='';}}/>{value?<>{originalFailed?<span className="image-unavailable">图片暂时无法显示</span>:<img key={attempt} src={!previewFailed&&asset?asset.preview.url:value} alt={label} onLoad={e=>setLoadedUrl(e.currentTarget.currentSrc===expectedUrl?expectedUrl:'')} onError={()=>{setLoadedUrl('');setError('图片预览暂时无法显示，原图片仍保留。');if(asset&&!previewFailed)setPreviewFailed(true);else setOriginalFailed(true);}}/>}</>:<button type="button" onClick={()=>input.current?.click()}><UploadSimple size={23}/><span>{busy?'正在准备图片':'上传图片'}</span><small>PNG / JPEG / WebP · 最大 10 MB</small></button>}</div>{value&&<div className="image-picker-actions"><button type="button" className="btn quiet danger remove-image" aria-label={`移除${label}`} onClick={()=>{token.current++;setBusy(false);setError('');setPreview(null);change.current('');}}><X size={14}/>移除</button><button type="button" className="btn quiet replace-image" onClick={()=>input.current?.click()}>替换图片</button></div>}
    {busy&&<small className="image-status" role="status">正在准备方向正确的图片预览…</small>}
    {asset&&!busy&&!loaded&&!previewFailed&&!originalFailed&&<small className="image-status" role="status">正在显示图片预览…</small>}
    {error&&<div className="image-error" role="alert"><span>{readableError(error,'图片暂时无法处理，请重新选择。')}</span><small>{value?'原图片仍保留。':'请选择其他图片或稍后重试。'}</small>{value&&<button type="button" className="btn quiet" onClick={()=>setAttempt(x=>x+1)}>重试预览</button>}</div>}
    {asset&&!busy&&loaded&&!previewFailed&&!originalFailed&&<div className="image-preview-meta"><small>预览 {asset.preview.width} × {asset.preview.height} · 原图保留</small><button type="button" className="text-add" onClick={()=>setExpanded(true)}>放大查看</button></div>}
    {expanded&&asset&&<div className="modal-scrim" onClick={e=>{if(e.target===e.currentTarget)setExpanded(false);}}><div className="modal image-lightbox" role="dialog" aria-modal="true" aria-label={`${label}预览`}><div className="modal-heading"><div><h2>{label}</h2><p>方向已校正，按比例缩放。原图没有改写。</p></div><button type="button" className="icon-btn" aria-label="关闭图片预览" onClick={()=>setExpanded(false)}><X/></button></div><img src={asset.preview.url} width={asset.preview.width} height={asset.preview.height} alt={`${label}标准预览`} onError={()=>{setLoadedUrl('');setError('图片预览暂时无法显示，原图片仍保留。');setPreviewFailed(true);setExpanded(false);}}/><div className="modal-actions"><a className="btn" href={asset.originalUrl} target="_blank" rel="noreferrer">查看原图</a><button type="button" className="btn primary" onClick={()=>setExpanded(false)}>关闭</button></div></div></div>}
  </div>;
}
