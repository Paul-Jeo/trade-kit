export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export function validateImageFile(file: Pick<File,'type'|'size'>) {
  if(!IMAGE_TYPES.includes(file.type))throw new Error('请选择 PNG、JPEG 或 WebP 图片');
  if(file.size<=0)throw new Error('图片为空，请重新选择');
  if(file.size>MAX_IMAGE_BYTES)throw new Error('单张图片不能超过 10 MB');
}
export function readImageFile(file: File): Promise<string> {
  validateImageFile(file);
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onload=()=>typeof reader.result==='string'?resolve(reader.result):reject(new Error('图片读取失败，请重新选择'));
    reader.onerror=()=>reject(new Error('图片读取失败，请重新选择'));reader.onabort=()=>reject(new Error('图片读取已取消'));reader.readAsDataURL(file);
  });
}
export type Asset = {
  id:string;mime:'image/png'|'image/jpeg'|'image/webp';size:number;sha256:string;width:number;height:number;originalUrl:string;
  preview:{mime:'image/png';width:number;height:number;size:number;sha256:string;version:string;url:string};
};
const pending=new Map<string,Promise<Asset>>();
const ready=new Map<string,Asset>();
export function getImageAsset(dataUrl:string):Promise<Asset> {
  const cached=ready.get(dataUrl);if(cached)return Promise.resolve(cached);
  const active=pending.get(dataUrl);if(active)return active;
  const task=(async()=>{
    const response=await fetch('/api/assets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dataUrl})});
    if(response.status===401 && typeof window!=='undefined')window.dispatchEvent(new Event('trade-kit-session-expired'));
    const result=await response.json();if(!response.ok)throw new Error(result.error||'图片预览准备失败，请重试');
    const asset=result.asset as Asset;
    if(!asset?.id || !asset.originalUrl || !asset.preview?.url ||  !Number.isSafeInteger(asset.preview.width) || !Number.isSafeInteger(asset.preview.height) || asset.preview.width<=0 || asset.preview.height<=0)throw new Error('图片预览结果无法确认，请重试');
    ready.set(dataUrl,asset);if(ready.size>16)ready.delete(ready.keys().next().value!);return asset;
  })();pending.set(dataUrl,task);void task.then(()=>pending.delete(dataUrl),()=>pending.delete(dataUrl));return task;
}
