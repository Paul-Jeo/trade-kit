import facebookChatPlaybookMd from './content/sales/facebook-chat-playbook.md?raw';
import fbFunnelDiagramUrl from './content/sales/fb-funnel-diagram.svg';

const MARKDOWN_BY_FILE: Record<string, string> = {
  'content/sales/facebook-chat-playbook.md': facebookChatPlaybookMd,
};

const ASSET_URL_BY_REF: Record<string, string> = {
  './fb-funnel-diagram.svg': fbFunnelDiagramUrl,
  'fb-funnel-diagram.svg': fbFunnelDiagramUrl,
};

export function getTradeGuideMarkdown(contentFile: string): string {
  return MARKDOWN_BY_FILE[contentFile] ?? '';
}

export function resolveTradeGuideAssetUrl(sanitizedSrc: string): string | null {
  if (Object.hasOwn(ASSET_URL_BY_REF, sanitizedSrc)) {
    return ASSET_URL_BY_REF[sanitizedSrc];
  }
  if (/^https:\/\//i.test(sanitizedSrc)) {
    return sanitizedSrc;
  }
  return null;
}
