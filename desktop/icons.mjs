import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import sharp from 'sharp';

const ROOT = join(import.meta.dirname, '..');

function extractSailPaths(brandMarkPath = join(ROOT, 'src/shared/BrandMark.tsx')) {
  const source = readFileSync(brandMarkPath, 'utf8');
  const paths = [...source.matchAll(/<path\s+d="([^"]+)"[^>]*\/>/g)];
  if (paths.length !== 3) throw new Error('请检查 BrandMark 的帆形路径');
  return paths.map(([raw, d]) => ({d, translucent: raw.includes('fillOpacity')}));
}

export function renderIconSvg(size = 1024, brandMarkPath = join(ROOT, 'src/shared/BrandMark.tsx')) {
  const sails = extractSailPaths(brandMarkPath);
  const rimWidth = size <= 48 ? '0.75' : '0.6';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}" fill="none">`,
    '  <defs>',
    '    <linearGradient id="vela-bg" x1="16" y1="0" x2="16" y2="32" gradientUnits="userSpaceOnUse">',
    '      <stop offset="0%" stop-color="#27292E"/>',
    '      <stop offset="46%" stop-color="#121316"/>',
    '      <stop offset="100%" stop-color="#050507"/>',
    '    </linearGradient>',
    '    <linearGradient id="vela-rim" x1="16" y1="0.3" x2="16" y2="31.7" gradientUnits="userSpaceOnUse">',
    '      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.22"/>',
    '      <stop offset="32%" stop-color="#FFFFFF" stop-opacity="0.06"/>',
    '      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>',
    '    </linearGradient>',
    '  </defs>',
    '  <rect width="32" height="32" rx="7" fill="url(#vela-bg)"/>',
    `  <rect x="0.35" y="0.35" width="31.3" height="31.3" rx="6.65" stroke="url(#vela-rim)" stroke-width="${rimWidth}"/>`,
    '  <g transform="translate(2.56 2.56) scale(0.84)" fill="#FFFFFF">',
    ...sails.map(({d, translucent}) => `    <path d="${d}"${translucent ? ' fill-opacity="0.78"' : ''}/>`),
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

export async function buildIconBuffers(brandMarkPath = join(ROOT, 'src/shared/BrandMark.tsx')) {
  const appSvg = renderIconSvg(1024, brandMarkPath);
  const faviconSvg = renderIconSvg(32, brandMarkPath);
  const renderPng = size => sharp(Buffer.from(renderIconSvg(size, brandMarkPath)))
    .resize(size, size)
    .png()
    .toBuffer();
  const png1024 = await renderPng(1024);
  const sizes = [16, 32, 48, 256];
  const frames = await Promise.all(sizes.map(renderPng));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (const [i, image] of frames.entries()) {
    const pos = 6 + 16 * i;
    header[pos] = header[pos + 1] = sizes[i] % 256;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(image.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += image.length;
  }
  const ico = Buffer.concat([header, ...frames]);
  return {appSvg, faviconSvg, png1024, ico};
}

export async function generateIcons(
  dir = join(import.meta.dirname, 'assets'),
  {faviconPath = join(ROOT, 'public/favicon.svg'), checkOnly = false} = {},
) {
  const {appSvg, faviconSvg, png1024, ico} = await buildIconBuffers();
  const targets = [
    [join(dir, 'icon.svg'), Buffer.from(appSvg)],
    [join(dir, 'icon.png'), png1024],
    [join(dir, 'icon.ico'), ico],
    ...(faviconPath ? [[faviconPath, Buffer.from(faviconSvg)]] : []),
  ];
  if (checkOnly) {
    for (const [file, expected] of targets) {
      if (!existsSync(file)) throw new Error('缺少图标文件：' + file);
      const actual = readFileSync(file);
      if (file.endsWith('.svg')) {
        if (actual.toString('utf8') !== expected.toString('utf8')) {
          throw new Error('图标 SVG 与单源定义不一致：' + file);
        }
      } else if (file.endsWith('.png')) {
        if (actual.length < 24 || actual.readUInt32BE(16) !== 1024 || actual.readUInt32BE(20) !== 1024) {
          throw new Error('icon.png 尺寸不是 1024x1024：' + file);
        }
      } else if (file.endsWith('.ico')) {
        if (actual.length < 22 || actual.readUInt16LE(4) !== 4) {
          throw new Error('icon.ico 帧数不是 4：' + file);
        }
      }
    }
    return {ok: true};
  }
  mkdirSync(dir, {recursive: true});
  for (const [file, content] of targets) writeFileSync(file, content);
  return {ok: true};
}

if (import.meta.main) {
  const checkOnly = process.argv.includes('--check');
  await generateIcons(undefined, {checkOnly});
}
