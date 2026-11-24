import {useRef, useState} from 'react';
import {ImageSquare, UploadSimple} from '@phosphor-icons/react';
import {readImageFile} from './image-client';
import {readableError} from './ui-errors';

// Product-library pictures are stored as asset ids (the sha256 the asset API returns),
// not as embedded data, so a product can keep any number of them.
export const assetPreview = (id: string) => `/api/assets/${id}/preview`;
const assetOriginal = (id: string) => `/api/assets/${id}/original`;

export async function uploadAsset(file: File): Promise<string> {
  const dataUrl = await readImageFile(file);
  const response = await fetch('/api/assets', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({dataUrl})});
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.asset?.id !== 'string') throw new Error(result.error || '图片上传失败，请重试');
  return result.asset.id as string;
}

// Older layouts print an order row's single `image` as embedded data; fill it from the first library picture.
export async function assetDataUrl(id: string): Promise<string> {
  const response = await fetch(assetOriginal(id));
  if (!response.ok) throw new Error('图片读取失败');
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片读取失败'));
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(blob);
  });
}

export function AssetThumb({id, alt, size = 56}: {id?: string; alt: string; size?: number}) {
  const [failed, setFailed] = useState(false);
  return <span className="asset-thumb" style={{width: size, height: size}}>
    {id && !failed ? <img src={assetPreview(id)} alt={alt} loading="lazy" onError={() => setFailed(true)}/> : <ImageSquare size={Math.round(size * .4)} aria-hidden/>}
  </span>;
}

export function UploadImages({onAdd, label = '添加图片'}: {onAdd: (ids: string[]) => void; label?: string}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(0), [error, setError] = useState('');
  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setError(''); setBusy(files.length);
    const ids: string[] = [], failed: string[] = [];
    for (const file of Array.from(files)) {
      try { ids.push(await uploadAsset(file)); }
      catch (e) { failed.push(`${file.name}：${readableError(e instanceof Error ? e.message : '', '上传失败')}`); }
      setBusy(n => n - 1);
    }
    if (ids.length) onAdd(ids);
    if (failed.length) setError(failed.join('；'));
  }
  return <div className="upload-images">
    <button type="button" className="asset-add" onClick={() => input.current?.click()} disabled={busy > 0}>
      <UploadSimple size={18} aria-hidden/><span>{busy ? `正在上传 ${busy} 张…` : label}</span>
    </button>
    <input ref={input} hidden type="file" multiple accept="image/png,image/jpeg,image/webp" onChange={e => { void pick(e.target.files); e.target.value = ''; }}/>
    {error && <p className="field-error" role="alert">{error}</p>}
  </div>;
}
