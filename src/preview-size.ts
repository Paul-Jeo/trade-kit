export function previewWidth(space: {width:number;height:number}, page: {width:number;height:number}, zoom: number | null) {
  return zoom === null ? Math.max(0, Math.min(space.width, space.height * page.width / page.height)) : space.width * zoom / 100;
}
