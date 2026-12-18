import {isMetaKey, isZaloKey} from '../chat-types.ts';

export interface PhoneTimezoneEntry {
  readonly dialCode: string;
  readonly country: string;
  readonly timeZone: string;
}

export interface ResolvePhoneTimezoneOptions {
  /**
   * True only when caller supplies a trusted international E.164 digit string
   * (for example WhatsApp-extracted peerPhone without a leading '+').
   * User-typed CRM phone fields must leave this false so bare local numbers are not guessed.
   */
  assumeInternational?: boolean;
}

export interface CustomerLocalTime {
  readonly dialCode: string;
  readonly country: string;
  readonly timeZone: string;
  readonly dayLabel: string;
  readonly timeLabel: string;
  readonly weekdayLabel: string;
  readonly fullLabel: string;
  readonly compactLabel: string;
  readonly isDaytime: boolean;
}

const WEEKDAY_ZH: Record<string, string> = {
  Sun: '周日',
  Mon: '周一',
  Tue: '周二',
  Wed: '周三',
  Thu: '周四',
  Fri: '周五',
  Sat: '周六',
};

const NON_PHONE_JID_RE = /@(?:g\.us|lid|broadcast|newsletter)$/i;
const WA_PHONE_JID_RE = /@(?:s\.whatsapp\.net|c\.us)$/i;
const VALID_PHONE_CHARS_RE = /^\+?[\d\s\-().]+$/;

const RAW_PHONE_TZ_ENTRIES: readonly PhoneTimezoneEntry[] = [
  // 3-digit calling codes (matched before shorter prefixes)
  {dialCode: '880', country: '孟加拉', timeZone: 'Asia/Dhaka'},
  {dialCode: '852', country: '中国香港', timeZone: 'Asia/Hong_Kong'},
  {dialCode: '853', country: '中国澳门', timeZone: 'Asia/Macau'},
  {dialCode: '855', country: '柬埔寨', timeZone: 'Asia/Phnom_Penh'},
  {dialCode: '886', country: '中国台湾', timeZone: 'Asia/Taipei'},
  {dialCode: '971', country: '阿联酋', timeZone: 'Asia/Dubai'},
  {dialCode: '966', country: '沙特', timeZone: 'Asia/Riyadh'},
  {dialCode: '972', country: '以色列', timeZone: 'Asia/Jerusalem'},
  {dialCode: '234', country: '尼日利亚', timeZone: 'Africa/Lagos'},
  {dialCode: '254', country: '肯尼亚', timeZone: 'Africa/Nairobi'},
  {dialCode: '212', country: '摩洛哥', timeZone: 'Africa/Casablanca'},
  {dialCode: '351', country: '葡萄牙', timeZone: 'Europe/Lisbon'},
  {dialCode: '380', country: '乌克兰', timeZone: 'Europe/Kyiv'},

  // 2-digit calling codes
  {dialCode: '63', country: '菲律宾', timeZone: 'Asia/Manila'},
  {dialCode: '84', country: '越南', timeZone: 'Asia/Ho_Chi_Minh'},
  {dialCode: '44', country: '英国', timeZone: 'Europe/London'},
  {dialCode: '49', country: '德国', timeZone: 'Europe/Berlin'},
  {dialCode: '33', country: '法国', timeZone: 'Europe/Paris'},
  {dialCode: '34', country: '西班牙', timeZone: 'Europe/Madrid'},
  {dialCode: '39', country: '意大利', timeZone: 'Europe/Rome'},
  {dialCode: '31', country: '荷兰', timeZone: 'Europe/Amsterdam'},
  {dialCode: '32', country: '比利时', timeZone: 'Europe/Brussels'},
  {dialCode: '41', country: '瑞士', timeZone: 'Europe/Zurich'},
  {dialCode: '46', country: '瑞典', timeZone: 'Europe/Stockholm'},
  {dialCode: '48', country: '波兰', timeZone: 'Europe/Warsaw'},
  {dialCode: '81', country: '日本', timeZone: 'Asia/Tokyo'},
  {dialCode: '82', country: '韩国', timeZone: 'Asia/Seoul'},
  {dialCode: '66', country: '泰国', timeZone: 'Asia/Bangkok'},
  {dialCode: '62', country: '印度尼西亚', timeZone: 'Asia/Jakarta'},
  {dialCode: '60', country: '马来西亚', timeZone: 'Asia/Kuala_Lumpur'},
  {dialCode: '65', country: '新加坡', timeZone: 'Asia/Singapore'},
  {dialCode: '91', country: '印度', timeZone: 'Asia/Kolkata'},
  {dialCode: '92', country: '巴基斯坦', timeZone: 'Asia/Karachi'},
  {dialCode: '95', country: '缅甸', timeZone: 'Asia/Yangon'},
  {dialCode: '98', country: '伊朗', timeZone: 'Asia/Tehran'},
  {dialCode: '90', country: '土耳其', timeZone: 'Europe/Istanbul'},
  {dialCode: '20', country: '埃及', timeZone: 'Africa/Cairo'},
  {dialCode: '27', country: '南非', timeZone: 'Africa/Johannesburg'},
  {dialCode: '61', country: '澳大利亚', timeZone: 'Australia/Sydney'},
  {dialCode: '64', country: '新西兰', timeZone: 'Pacific/Auckland'},
  {dialCode: '55', country: '巴西', timeZone: 'America/Sao_Paulo'},
  {dialCode: '52', country: '墨西哥', timeZone: 'America/Mexico_City'},
  {dialCode: '57', country: '哥伦比亚', timeZone: 'America/Bogota'},
  {dialCode: '56', country: '智利', timeZone: 'America/Santiago'},
  {dialCode: '51', country: '秘鲁', timeZone: 'America/Lima'},
  {dialCode: '54', country: '阿根廷', timeZone: 'America/Argentina/Buenos_Aires'},
  {dialCode: '86', country: '中国', timeZone: 'Asia/Shanghai'},

  // 1-digit calling codes
  {dialCode: '1', country: '美加', timeZone: 'America/New_York'},
  {dialCode: '7', country: '俄罗斯', timeZone: 'Europe/Moscow'},
];

export const PHONE_TIMEZONE_TABLE: readonly PhoneTimezoneEntry[] = [...RAW_PHONE_TZ_ENTRIES].sort(
  (a, b) => b.dialCode.length - a.dialCode.length,
);

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, formatter);
    return formatter;
  } catch {
    return null;
  }
}

function extractInternationalDigits(
  rawPhone: string | null | undefined,
  assumeInternational: boolean,
): string {
  if (!rawPhone) return '';
  const trimmed = rawPhone.trim();
  if (!trimmed) return '';
  if (isMetaKey(trimmed) || /^meta:/i.test(trimmed) || isZaloKey(trimmed) || /^zalo:/i.test(trimmed)) return '';
  if (NON_PHONE_JID_RE.test(trimmed)) return '';

  const isWaPhoneJid = WA_PHONE_JID_RE.test(trimmed);
  if (trimmed.includes('@') && !isWaPhoneJid) return '';

  if (isWaPhoneJid) {
    const localPart = trimmed.replace(WA_PHONE_JID_RE, '');
    if (!/^\d+$/.test(localPart)) return '';
    if (localPart.startsWith('0')) return '';
    if (localPart.length < 8 || localPart.length > 15) return '';
    return localPart;
  }

  if (!VALID_PHONE_CHARS_RE.test(trimmed)) return '';

  const hasPlus = trimmed.startsWith('+');
  const digitsOnly = trimmed.replace(/\D/g, '');
  if (!digitsOnly) return '';

  const hasDoubleZero = !hasPlus && digitsOnly.startsWith('00');
  if (!hasPlus && !hasDoubleZero && !assumeInternational) {
    return '';
  }
  if (!hasPlus && !hasDoubleZero && digitsOnly.startsWith('0')) {
    return '';
  }

  const normalized = hasDoubleZero ? digitsOnly.slice(2) : digitsOnly;
  if (!normalized || normalized.startsWith('0')) return '';
  if (normalized.length < 8 || normalized.length > 15) return '';
  return normalized;
}

function matchesCountryLength(dialCode: string, digits: string): boolean {
  const subscriber = digits.slice(dialCode.length);
  if (dialCode === '1') {
    // NANP: 1 + NXX-NXX-XXXX (11 digits total, area code & exchange start with 2-9)
    return digits.length === 11 && /^[2-9]\d{2}[2-9]\d{6}$/.test(subscriber);
  }
  if (dialCode === '86') {
    return digits.length >= 12 && digits.length <= 13;
  }
  if (dialCode === '7') {
    return digits.length === 11;
  }
  return subscriber.length >= 6;
}

export function resolvePhoneTimezone(
  rawPhone: string | null | undefined,
  options: ResolvePhoneTimezoneOptions = {},
): PhoneTimezoneEntry | null {
  const digits = extractInternationalDigits(rawPhone, Boolean(options.assumeInternational));
  if (!digits) return null;
  for (const entry of PHONE_TIMEZONE_TABLE) {
    if (digits.startsWith(entry.dialCode) && matchesCountryLength(entry.dialCode, digits)) {
      return entry;
    }
  }
  return null;
}

export function formatCustomerLocalTime(
  rawPhone: string | null | undefined,
  now: Date = new Date(),
  options: ResolvePhoneTimezoneOptions = {},
): CustomerLocalTime | null {
  const entry = resolvePhoneTimezone(rawPhone, options);
  if (!entry) return null;
  if (!Number.isFinite(now.getTime())) return null;
  const formatter = getFormatter(entry.timeZone);
  if (!formatter) return null;

  const parts = formatter.formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(part => part.type === type)?.value ?? '';

  const day = pick('day');
  const rawHour = pick('hour');
  const minute = pick('minute');
  const weekdayEn = pick('weekday');
  if (!day || !rawHour || !minute) return null;

  const hourNum = Number(rawHour) % 24;
  const hourStr = String(hourNum).padStart(2, '0');
  const dayLabel = `${day}日`;
  const timeLabel = `${hourStr}:${minute}`;
  const weekdayLabel = WEEKDAY_ZH[weekdayEn] ?? '';
  const head = [dayLabel, timeLabel, weekdayLabel].filter(Boolean).join(' ');

  return {
    dialCode: entry.dialCode,
    country: entry.country,
    timeZone: entry.timeZone,
    dayLabel,
    timeLabel,
    weekdayLabel,
    fullLabel: `${head} · ${entry.country}`,
    compactLabel: `${entry.country} ${timeLabel}`,
    isDaytime: hourNum >= 6 && hourNum < 19,
  };
}

export function resolveCustomerLocalTimeForChat(
  input: {
    isGroup?: boolean;
    peerPhone?: string | null;
    peerJid?: string | null;
    customerPhone?: string | null;
  },
  now: Date = new Date(),
): CustomerLocalTime | null {
  if (input.isGroup) return null;
  const fromPeerPhone = formatCustomerLocalTime(input.peerPhone, now, {
    assumeInternational: true,
  });
  if (fromPeerPhone) return fromPeerPhone;

  if (!isMetaKey(input.peerJid) && !isZaloKey(input.peerJid)) {
    const fromPeerJid = formatCustomerLocalTime(input.peerJid, now, {
      assumeInternational: false,
    });
    if (fromPeerJid) return fromPeerJid;
  }

  return formatCustomerLocalTime(input.customerPhone, now, {
    assumeInternational: false,
  });
}
