import {normalizeChatPlatform, type ChatPlatform} from '../chat-types.ts';
import {orderSection} from '../orders/disclosure.ts';

export type PrimarySection = 'overview' | 'chat' | 'orders' | 'customers' | 'library' | 'settings';
export type SubnavKind = 'none' | 'chat' | 'order' | 'library' | 'settings';
export type SettingsSectionId = 'companies' | 'templates' | 'members' | 'translation';

export interface ChatPlatformItem {
  id: ChatPlatform;
  label: string;
}

export interface PrimaryNavItem {
  id: PrimarySection;
  to: string;
  label: string;
}

export interface SettingsSectionItem {
  id: SettingsSectionId;
  label: string;
}

export interface SubnavLinkItem {
  to: string;
  label: string;
}

export const RAIL_WIDTH = 72;
export const SUBNAV_WIDTH = 212;
export const SUBNAV_COLLAPSED_KEY = 'trade-kit-subnav-collapsed-v1';

export const chatPlatformItems: readonly ChatPlatformItem[] = [
  {id: 'whatsapp', label: 'WhatsApp'},
  {id: 'zalo', label: 'Zalo'},
  {id: 'meta', label: 'Meta Business'},
];

export const librarySubnavItems: readonly SubnavLinkItem[] = [
  {to: '/library', label: '产品库'},
  {to: '/glossary', label: '术语和译法'},
];

function normalizePath(pathname: string): string {
  const clean = pathname.split(/[?#]/)[0].replace(/\/+$/, '');
  return clean || '/';
}

function matchesPrefix(path: string, prefix: string): boolean {
  const lower = path.toLowerCase();
  return lower === prefix || lower.startsWith(`${prefix}/`);
}

export function activePrimarySection(pathname: string): PrimarySection {
  const path = normalizePath(pathname);
  if (path === '/' || matchesPrefix(path, '/overview')) return 'overview';
  if (matchesPrefix(path, '/chat')) return 'chat';
  if (matchesPrefix(path, '/records') || matchesPrefix(path, '/orders')) return 'orders';
  if (matchesPrefix(path, '/customers')) return 'customers';
  if (matchesPrefix(path, '/library') || matchesPrefix(path, '/glossary')) return 'library';
  if (matchesPrefix(path, '/settings')) return 'settings';
  return 'overview';
}

export function primaryNavItems({
  phase2Enabled,
  phase3Enabled,
  clientMode,
}: {
  phase2Enabled: boolean;
  phase3Enabled: boolean;
  clientMode: boolean;
}): PrimaryNavItem[] {
  return [
    {id: 'overview', to: '/', label: '概览'},
    ...(!clientMode ? [{id: 'chat' as const, to: '/chat', label: '聊天'}] : []),
    {id: 'orders', to: '/records', label: '订单'},
    ...(phase3Enabled && !clientMode ? [{id: 'customers' as const, to: '/customers', label: '客户'}] : []),
    ...(phase2Enabled ? [{id: 'library' as const, to: '/library', label: '资料'}] : []),
    {id: 'settings', to: '/settings', label: '设置'},
  ];
}

export function resolveSubnavKind(
  pathname: string,
  options: {hasActiveOrder: boolean; phase2Enabled: boolean},
): SubnavKind {
  const path = normalizePath(pathname);
  if (matchesPrefix(path, '/chat')) return 'chat';
  const orderMatch = path.match(/^\/orders\/([^/]+)/i);
  if (options.hasActiveOrder && orderMatch && orderMatch[1].toLowerCase() !== 'new') return 'order';
  if (options.phase2Enabled && (matchesPrefix(path, '/library') || matchesPrefix(path, '/glossary'))) return 'library';
  if (matchesPrefix(path, '/settings')) return 'settings';
  return 'none';
}

export function isOrderLinkedSectionActive(pathname: string, orderId: string, section: string): boolean {
  if (!orderId) return false;
  const path = normalizePath(pathname);
  const match = path.match(/^\/orders\/([^/]+)(?:\/([^/]+))?$/i);
  if (!match || match[1] !== orderId) return false;
  if (match[2]?.toLowerCase() === 'history') return false;
  return orderSection(match[2]) === section.toLowerCase();
}

export function subnavTitle(kind: Exclude<SubnavKind, 'none'>): string {
  if (kind === 'chat') return '聊天';
  if (kind === 'order') return '订单导航';
  if (kind === 'library') return '资料库';
  return '系统设置';
}

export function resolveChatPlatform(raw: string | null | undefined): ChatPlatform {
  return normalizeChatPlatform(raw);
}

export function chatPlatformPath(platform: ChatPlatform): string {
  return `/chat?platform=${platform}`;
}

export function settingsSections({
  isAdmin,
  openAccess,
}: {
  isAdmin: boolean;
  openAccess: boolean;
}): SettingsSectionItem[] {
  if (!isAdmin) return [{id: 'templates', label: '模板管理'}];
  return [
    {id: 'companies', label: '公司资料'},
    {id: 'templates', label: '模板管理'},
    ...(openAccess ? [] : [{id: 'members' as const, label: '成员'}]),
    {id: 'translation', label: '翻译服务'},
  ];
}

export function resolveSettingsSection(
  raw: string | null | undefined,
  options: {isAdmin: boolean; openAccess: boolean},
): SettingsSectionId {
  const allowed = settingsSections(options);
  return allowed.find(item => item.id === raw)?.id ?? allowed[0].id;
}

export function settingsPath(section: SettingsSectionId): string {
  return `/settings?section=${section}`;
}

export function readSubnavCollapsed(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    return target?.getItem(SUBNAV_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveSubnavCollapsed(collapsed: boolean, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(SUBNAV_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    /* localStorage may be unavailable */
  }
}

export function shellOffsetPx({
  hasSidebar,
  hasSubnav,
  subnavCollapsed,
}: {
  hasSidebar: boolean;
  hasSubnav: boolean;
  subnavCollapsed: boolean;
}): number {
  if (!hasSidebar) return 0;
  return hasSubnav && !subnavCollapsed ? RAIL_WIDTH + SUBNAV_WIDTH : RAIL_WIDTH;
}
