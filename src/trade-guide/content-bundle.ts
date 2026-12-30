import {resolveTradeGuideAssetUrlFromMap} from './manifest.ts';

const RAW_MARKDOWN_BY_PATH: Record<string, string> =
  import.meta.env
    ? import.meta.glob<string>('./content/**/*.md', {
        eager: true,
        query: '?raw',
        import: 'default',
      })
    : {};

const BUNDLED_ASSETS_BY_PATH: Record<string, string> =
  import.meta.env
    ? import.meta.glob<string>('./content/**/*.{png,jpg,jpeg,webp,gif,svg}', {
        eager: true,
        import: 'default',
      })
    : {};

export function getTradeGuideMarkdown(contentFile: string): string {
  const normalized = contentFile.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const dotKey = `./${normalized}`;
  if (Object.hasOwn(RAW_MARKDOWN_BY_PATH, dotKey)) return RAW_MARKDOWN_BY_PATH[dotKey];
  if (Object.hasOwn(RAW_MARKDOWN_BY_PATH, normalized)) return RAW_MARKDOWN_BY_PATH[normalized];
  return '';
}

export function resolveTradeGuideAssetUrl(sanitizedSrc: string, contentFile: string): string | null {
  return resolveTradeGuideAssetUrlFromMap(sanitizedSrc, contentFile, BUNDLED_ASSETS_BY_PATH);
}
