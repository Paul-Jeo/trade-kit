// Store each embedded image once. Exported backups remain ordinary portable JSON.
export function encodeBackup(value: unknown): string {
  const images: string[] = [];
  const indexes = new Map<string, number>();
  const data = JSON.parse(JSON.stringify(value, (_key, item) => {
    if (typeof item !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(item)) return item;
    let index = indexes.get(item);
    if (index === undefined) { index = images.length; indexes.set(item, index); images.push(item); }
    return { $quoteImage: index };
  }));
  return JSON.stringify({ format: 'trade-kit-images-v1', images, data });
}
export function decodeBackup(raw: string): any {
  const packed = JSON.parse(raw);
  if (packed?.format !== 'trade-kit-images-v1') return packed;
  if (!Array.isArray(packed.images) || packed.images.some((s: unknown) => typeof s !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(s))) throw new Error('备份图片格式错误');
  return JSON.parse(JSON.stringify(packed.data), (_key, item) => {
    if (item && typeof item === 'object' && Object.keys(item).length === 1 && '$quoteImage' in item) {
      if (!Number.isSafeInteger(item.$quoteImage) || typeof packed.images[item.$quoteImage] !== 'string') throw new Error('备份图片引用无效');
      return packed.images[item.$quoteImage];
    }
    return item;
  });
}
