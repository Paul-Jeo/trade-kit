export function previewWidth(space: {width:number;height:number}, page: {width:number;height:number}, zoom: number | null | undefined) {
  return zoom === undefined ? Math.min(space.width * .75, 820) : zoom === null ? Math.max(0, Math.min(space.width, space.height * page.width / page.height)) : space.width * zoom / 100;
}

const zoomKey='trade-kit-preview-zoom-v2';
export function readPreviewZoom():number|null|undefined {
 try{const raw=localStorage.getItem(zoomKey);if(raw==='null')return null;if(raw!==null){const n=Number(raw);if(Number.isFinite(n)&&n>=10&&n<=180)return n;}}catch{/* Storage may be blocked. */}
 return undefined;
}
export function savePreviewZoom(zoom:number|null|undefined){if(zoom===undefined)return;try{localStorage.setItem(zoomKey,JSON.stringify(zoom));}catch{/* Storage may be blocked. */}}
