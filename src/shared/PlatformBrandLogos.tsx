import type {ChatPlatform} from '../chat-types.ts';

export const PLATFORM_BRAND_COLORS: Readonly<Record<ChatPlatform, string>> = Object.freeze({
  whatsapp: '#25D366',
  zalo: '#0068FF',
  meta: '#0081FB',
});

export interface PlatformBrandLogoProps {
  size?: number;
  className?: string;
  title?: string;
}

export function WhatsAppBrandLogo({size = 22, className = '', title}: PlatformBrandLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className || undefined}
      data-brand-logo="whatsapp"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      aria-label={title}
    >
      <path
        d="M12 2.2A9.8 9.8 0 0 0 3.5 16.9L2.2 21.8l5-1.3A9.8 9.8 0 1 0 12 2.2Z"
        fill="#25D366"
      />
      <path
        d="M16.6 14.3c-.2-.1-1.4-.7-1.6-.8-.2-.1-.4-.1-.5.1l-.7.9c-.1.2-.3.2-.5.1a7.4 7.4 0 0 1-2.2-1.4 8.2 8.2 0 0 1-1.5-1.9c-.1-.2 0-.4.1-.5l.5-.6c.1-.2.2-.3.2-.4s0-.3-.1-.4l-.7-1.7c-.2-.4-.4-.4-.6-.4h-.5c-.2 0-.5.1-.7.3-.2.3-.9.9-.9 2.2s1 2.5 1.1 2.7c.1.2 1.9 3 4.7 4.1 1.8.7 2.4.8 3.2.6.6-.1 1.4-.6 1.6-1.2.2-.6.2-1.1.1-1.2-.1-.1-.2-.2-.4-.3Z"
        fill="#ffffff"
      />
    </svg>
  );
}

export function ZaloBrandLogo({size = 22, className = '', title}: PlatformBrandLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className || undefined}
      data-brand-logo="zalo"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      aria-label={title}
    >
      <rect x="2.2" y="2.2" width="19.6" height="19.6" rx="5.5" fill="#0068FF"/>
      <path
        d="M7.2 8.2h9.6v1.6l-6.4 6h6.6v1.9H7v-1.6l6.4-6H7.2V8.2Z"
        fill="#ffffff"
      />
    </svg>
  );
}

export function MetaBrandLogo({size = 22, className = '', title}: PlatformBrandLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className || undefined}
      data-brand-logo="meta"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      aria-label={title}
    >
      <path
        d="M6.8 7.5c-2.5 0-4.3 2.5-4.3 5.2 0 2.3 1.3 3.8 3.1 3.8 1.6 0 2.8-1 4.4-3.6l1.1-1.8 1.1 1.8c1.6 2.6 2.8 3.6 4.4 3.6 1.8 0 3.1-1.5 3.1-3.8 0-2.7-1.8-5.2-4.3-5.2-1.7 0-3 1.2-4.3 3.3-1.3-2.1-2.6-3.3-4.3-3.3Zm0 2.1c1 0 1.9.9 3 2.7l.4.7-.4.7c-1.1 1.8-2 2.7-3 2.7-1 0-1.9-.8-1.9-3.7 0-2.2.9-3.1 1.9-3.1Zm10.4 0c1 0 1.9.9 1.9 3.1 0 2.9-.9 3.7-1.9 3.7-1 0-1.9-.9-3-2.7l-.4-.7.4-.7c1.1-1.8 2-2.7 3-2.7Z"
        fill="#0081FB"
      />
    </svg>
  );
}

export function PlatformBrandLogo({
  platform,
  size = 22,
  className = '',
  title,
}: PlatformBrandLogoProps & {platform: ChatPlatform}) {
  if (platform === 'zalo') {
    return <ZaloBrandLogo size={size} className={className} title={title}/>;
  }
  if (platform === 'meta') {
    return <MetaBrandLogo size={size} className={className} title={title}/>;
  }
  return <WhatsAppBrandLogo size={size} className={className} title={title}/>;
}
