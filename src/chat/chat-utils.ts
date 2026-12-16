import type {
  ChatCustomer,
  ChatMediaItem,
  ChatMessage,
  ChatThread,
  WaAccount,
  WaAccountStatus,
} from '../chat-types.ts';
import type {Customer} from '../domain.ts';

const INLINE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const SHANGHAI_TZ = 'Asia/Shanghai';

export function isInlineImageMime(mime: string | null | undefined): boolean {
  if (!mime) return false;
  const normalized = mime.split(';')[0].trim().toLowerCase();
  return INLINE_IMAGE_MIMES.has(normalized);
}

export function isInlineImageMedia(
  media: Pick<ChatMediaItem, 'status' | 'detectedMime'>,
): boolean {
  return media.status === 'uploaded' && isInlineImageMime(media.detectedMime);
}

export function mediaDownloadUrl(mediaId: string): string {
  return `/api/chat/media/${encodeURIComponent(mediaId)}`;
}

function trimDecimal(value: number, fractionDigits: number): string {
  return value.toFixed(fractionDigits).replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${trimDecimal(kb, kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${trimDecimal(mb, 1)} MB`;
  const gb = mb / 1024;
  return `${trimDecimal(gb, 2)} GB`;
}

interface DateParts {
  year: number;
  month: string;
  day: string;
  hour: string;
  minute: string;
  daySerial: number;
}

const shanghaiPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: SHANGHAI_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function toShanghaiParts(date: Date): DateParts {
  const parts = shanghaiPartsFormatter.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '00';
  const year = Number(pick('year'));
  const month = pick('month');
  const day = pick('day');
  const hour = pick('hour');
  const minute = pick('minute');
  const daySerial = Math.floor(Date.UTC(year, Number(month) - 1, Number(day)) / 86_400_000);
  return {year, month, day, hour, minute, daySerial};
}

function parseIsoDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

export function formatThreadTime(iso: string | null | undefined, now = new Date()): string {
  const date = parseIsoDate(iso);
  if (!date) return '';
  const target = toShanghaiParts(date);
  const current = toShanghaiParts(now);
  const dayDiff = current.daySerial - target.daySerial;
  if (dayDiff === 0) return `${target.hour}:${target.minute}`;
  if (dayDiff === 1) return '昨天';
  if (target.year === current.year) return `${target.month}-${target.day}`;
  return `${target.year}-${target.month}-${target.day}`;
}

export function formatMessageTime(iso: string | null | undefined, now = new Date()): string {
  const date = parseIsoDate(iso);
  if (!date) return '';
  const target = toShanghaiParts(date);
  const current = toShanghaiParts(now);
  const hm = `${target.hour}:${target.minute}`;
  const dayDiff = current.daySerial - target.daySerial;
  if (dayDiff === 0) return hm;
  if (dayDiff === 1) return `昨天 ${hm}`;
  if (target.year === current.year) return `${target.month}-${target.day} ${hm}`;
  return `${target.year}-${target.month}-${target.day} ${hm}`;
}

export function stripJid(jid: string | null | undefined): string {
  if (!jid) return '';
  return jid.trim().replace(/@(?:s\.whatsapp\.net|c\.us|g\.us|lid)$/i, '');
}

export function pendingAccounts(accounts: readonly WaAccount[]): WaAccount[] {
  return accounts.filter(account => account.status === 'pending');
}

export function accountStatusLabel(status: WaAccountStatus): string {
  if (status === 'pending') return '待审批';
  if (status === 'active') return '已启用';
  return '已停用';
}

export function accountSelfReportedInfo(account: Pick<WaAccount, 'label' | 'displayPhone'>): string {
  const label = account.label.trim();
  const phone = account.displayPhone.trim();
  if (label && phone && label !== phone) return `${label} · ${phone}`;
  return label || phone;
}

export function accountDisplayLabel(account: Pick<WaAccount, 'label' | 'displayPhone' | 'waJid'>): string {
  const jid = account.waJid.trim();
  const self = accountSelfReportedInfo(account);
  if (jid && self && self !== jid) return `${jid} · ${self}`;
  return jid || self || '未命名账号';
}

export function formatAccountOptionLabel(
  account: Pick<WaAccount, 'waJid' | 'label' | 'displayPhone' | 'status' | 'memberName'>,
  options: {includeMemberName?: boolean} = {},
): string {
  const jid = account.waJid.trim();
  const self = accountSelfReportedInfo(account);
  const parts: string[] = [];
  if (jid) parts.push(jid);
  if (options.includeMemberName && account.memberName.trim()) parts.push(account.memberName.trim());
  if (self && self !== jid) parts.push(self);
  const base = parts.join(' · ') || '未命名账号';
  return account.status !== 'active' ? `${base}（${accountStatusLabel(account.status)}）` : base;
}

export function threadDisplayTitle(
  thread: Pick<ChatThread, 'customer' | 'peerName' | 'peerPhone' | 'peerJid'>,
): string {
  return (
    thread.customer?.name.trim() ||
    thread.peerName.trim() ||
    thread.peerPhone.trim() ||
    stripJid(thread.peerJid) ||
    '未知联系人'
  );
}

export function threadSecondaryInfo(
  thread: Pick<ChatThread, 'customer' | 'peerName' | 'peerPhone' | 'isGroup'>,
): string {
  const parts: string[] = [];
  if (thread.isGroup) parts.push('群聊');
  const title = thread.customer?.name.trim() || thread.peerName.trim();
  const peerName = thread.peerName.trim();
  const peerPhone = thread.peerPhone.trim();
  if (thread.customer) {
    if (peerName && peerName !== title) parts.push(peerName);
    if (peerPhone && peerPhone !== title && peerPhone !== peerName) parts.push(peerPhone);
  } else if (peerName && peerPhone && peerPhone !== peerName) {
    parts.push(peerPhone);
  }
  return parts.join(' · ');
}

export function messagePreviewText(
  thread: Pick<ChatThread, 'lastPreview' | 'lastDirection'>,
): string {
  const clean = thread.lastPreview.replace(/\s+/g, ' ').trim();
  if (!clean) return '暂无文字内容';
  return thread.lastDirection === 'out' ? `我：${clean}` : clean;
}

export function mediaStatusLabel(status: ChatMediaItem['status']): string {
  if (status === 'too_large') return '原件超 50MB 未留存';
  if (status === 'pending') return '原件待留存';
  if (status === 'failed') return '留存失败';
  return '';
}

export function messageEditLabel(msg: Pick<ChatMessage, 'editedAt' | 'revisionsCount'>): string {
  if (!msg.editedAt && msg.revisionsCount <= 0) return '';
  return msg.revisionsCount > 0 ? `已编辑（${msg.revisionsCount} 次修改）` : '已编辑';
}

export function memberOptionsFromAccounts(accounts: readonly WaAccount[]): {id: string; name: string}[] {
  const map = new Map<string, string>();
  for (const account of accounts) {
    if (!map.has(account.memberId)) {
      map.set(account.memberId, account.memberName || '未命名成员');
    }
  }
  return [...map.entries()]
    .map(([id, name]) => ({id, name}))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export function accountsForMember(accounts: readonly WaAccount[], memberId: string): WaAccount[] {
  if (!memberId) return [...accounts];
  return accounts.filter(account => account.memberId === memberId);
}

export function sortCustomerOptions(
  customers: readonly Customer[],
  candidates: readonly ChatCustomer[],
  query = '',
): {recommended: Customer[]; others: Customer[]} {
  const needle = query.trim().toLowerCase();
  const candidateIds = new Set(candidates.map(item => item.id));
  const recommended: Customer[] = [];
  const others: Customer[] = [];
  for (const customer of customers) {
    if (customer.disabled) continue;
    if (needle) {
      const hay = `${customer.name} ${customer.phone} ${customer.contact}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }
    if (candidateIds.has(customer.id)) recommended.push(customer);
    else others.push(customer);
  }
  recommended.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  others.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return {recommended, others};
}

export function mergeOlderMessages(
  older: readonly ChatMessage[],
  current: readonly ChatMessage[],
): ChatMessage[] {
  if (!older.length) return [...current];
  const seen = new Set(current.map(item => item.id));
  const uniqueOlder = older.filter(item => !seen.has(item.id));
  return [...uniqueOlder, ...current];
}

export function mergeMoreThreads(
  current: readonly ChatThread[],
  incoming: readonly ChatThread[],
): ChatThread[] {
  if (!incoming.length) return [...current];
  const seen = new Set(current.map(item => item.id));
  return [...current, ...incoming.filter(item => !seen.has(item.id))];
}
