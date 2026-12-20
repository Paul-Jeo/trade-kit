import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import sharp from 'sharp';

export async function generateIcons(dir = join(import.meta.dirname, 'assets')) {
  const source = readFileSync(join(import.meta.dirname, '../src/shared/BrandMark.tsx'), 'utf8');
  const paths = [...source.matchAll(/<path\s+d="([^"]+)"[^>]*\/>/g)];
  if (paths.length !== 3) throw new Error('请检查 BrandMark 的帆形路径');
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="512" height="512" fill="white">',
    '  <rect width="32" height="32" rx="7" fill="#14213D"/>',
    ...paths.map(([path, d]) => '  <path d="' + d + '"' + (path.includes('fillOpacity') ? ' fill-opacity="0.78"' : '') + '/>'),
    '</svg>', '',
  ].join('\n');
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, 'icon.svg'), svg);
  const png = size => sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();
  writeFileSync(join(dir, 'icon.png'), await png(512));
  const sizes = [16, 32, 48, 256];
  const images = await Promise.all(sizes.map(png));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (const [i, image] of images.entries()) {
    const pos = 6 + 16 * i;
    header[pos] = header[pos + 1] = sizes[i] % 256;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(image.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += image.length;
  }
  writeFileSync(join(dir, 'icon.ico'), Buffer.concat([header, ...images]));
}

if (import.meta.main) await generateIcons();
