import { isCrmInstant } from './crm-domain.ts';
import { PROSPECT_ADDRESS_KINDS, PROSPECT_MAPS_VERDICTS, type LeadUpdateInput, type ProspectAddress,
  type ProspectContact } from './prospect-types.ts';
import { DOSSIER_DIMENSIONS, EVIDENCE_SOURCES, PROSPECT_BUCKETS, PROSPECT_CRM_FIELDS, PROSPECT_SOURCES,
  type LeadSummary, type ProspectLeadFilters, type ProspectLeadStage, type ProspectOutreachDraft, type ProspectSocialLinks,
  type ProspectSource, type RegionMarketMetric,
  type AppliedFields, type CrmDecisions, type CrmFieldDiff, type DossierAssessment, type DossierDimension,
  type DossierStatus, type EvidenceInput, type ProspectCrmCustomer, type ProspectEvidence,
  type ContactEvent, type FollowupStep, type OutreachFields, type OutreachGate,
  type MarketResearchReport, type ProspectBucket, type ProspectCandidate,
  type ProspectCounts, type ProspectHit, type ProspectIdentity, type ResearchInput, type RestoreAction } from './prospect-types.ts';

function field(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max || /[\0\ud800-\udfff]/u.test(value)) throw new Error('请检查输入内容');
  return value.trim();
}

function detailText(value: unknown, max: number) {
  const text = field(value,max);
  if (typeof value !== 'string' || /[\p{Cc}\p{Cs}]/u.test(value)) throw new Error('请检查联系资料');
  const cleaned = cleanPublicText(text);
  if (cleaned.length > max || /[\p{Cc}\p{Cs}]/u.test(cleaned)) throw new Error('请检查联系资料');
  return cleaned;
}

function contactEmail(raw: unknown) {
  const email = field(raw,320).toLowerCase();
  if (email && !isValidOutreachEmail(email)) throw new Error('请输入有效的邮箱地址');
  return email;
}

function details<T extends {id:string}>(items:T[], parse:(item:T) => T) {
  if (!Array.isArray(items) || items.length > 10) throw new Error('地址和联系人各最多 10 条');
  const result = items.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('请检查地址或联系人');
    return parse(item);
  });
  if (result.some(item => !item.id) || new Set(result.map(item => item.id)).size !== result.length)
    throw new Error('请检查地址或联系人编号');
  return result;
}

function parseAddress(item: ProspectAddress): ProspectAddress {
  const {kind,mapsVerdict,mapsReviewedAt} = item;
  const address = detailText(item.address,400);
  if (!address || !PROSPECT_ADDRESS_KINDS.includes(kind) || !PROSPECT_MAPS_VERDICTS.includes(mapsVerdict))
    throw new Error('请检查地址和地图核对结果');
  const result: ProspectAddress = {id:field(item.id,128),kind,address,mapsVerdict};
  if (item.country !== undefined) result.country = detailText(item.country,160);
  if (item.mapsNote !== undefined) result.mapsNote = cleanPublicText(field(item.mapsNote,1000));
  if (item.mapsUrl !== undefined) {
    result.mapsUrl = field(item.mapsUrl,2048);
    if (result.mapsUrl && !officialMapsUrl(result.mapsUrl)) throw new Error('请填写官方地图链接');
  }
  if (item.sourceUrl !== undefined) {
    result.sourceUrl = field(item.sourceUrl,2048);
    if (result.sourceUrl && !officialMapsUrl(result.sourceUrl)) publicWebUrl(result.sourceUrl);
  }
  if (mapsReviewedAt !== undefined) {
    if (mapsReviewedAt !== null && !isCrmInstant(field(mapsReviewedAt,50))) throw new Error('请检查核对时间');
    result.mapsReviewedAt = mapsReviewedAt;
  }
  return result;
}

function parseContact(item: ProspectContact): ProspectContact {
  const result: ProspectContact = {id:field(item.id,128),name:detailText(item.name,120)};
  if (item.title !== undefined) result.title = detailText(item.title,160);
  if (item.email !== undefined) result.email = contactEmail(item.email);
  if (item.phone !== undefined) result.phone = detailText(item.phone,64);
  if (item.whatsapp !== undefined) result.whatsapp = detailText(item.whatsapp,64);
  if (item.note !== undefined) result.note = cleanPublicText(field(item.note,1000));
  if (item.isPrimary !== undefined) {
    if (typeof item.isPrimary !== 'boolean') throw new Error('请检查主联系人');
    result.isPrimary = item.isPrimary;
  }
  return result;
}

export function leadUpdateInput(raw: LeadUpdateInput, existing?: ProspectContact[]): LeadUpdateInput {
  const patch: LeadUpdateInput = {};
  for (const key of ['ignored','verificationHold'] as const) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'boolean') throw new Error('请检查核验状态');
    patch[key] = raw[key];
  }
  if (raw.notes !== undefined) patch.notes = field(raw.notes,4000);
  if (raw.country !== undefined) patch.country = detailText(raw.country,160);
  if (raw.addresses !== undefined) patch.addresses = details(raw.addresses,parseAddress);
  if (raw.contacts !== undefined) patch.contacts = details(raw.contacts,parseContact);
  if (raw.contactTitle !== undefined) patch.contactTitle = detailText(raw.contactTitle,160);
  if (raw.contactPerson !== undefined) patch.contactPerson = detailText(raw.contactPerson,120);
  if (raw.email !== undefined) patch.email = contactEmail(raw.email);
  if (raw.phone !== undefined) patch.phone = detailText(raw.phone,64);
  if (raw.whatsapp !== undefined) patch.whatsapp = detailText(raw.whatsapp,64);
  const contacts = patch.contacts ?? existing;
  const primary = contacts?.filter(c => c.isPrimary);
  if (primary && primary.length > 1) throw new Error('只能指定一位主联系人');
  if (contacts && primary?.length) {
    const person = {...primary[0]};
    if (patch.contactPerson !== undefined) person.name = patch.contactPerson;
    if (patch.contactTitle !== undefined) person.title = patch.contactTitle;
    for (const key of ['email','phone','whatsapp'] as const) {
      if (patch[key] !== undefined) person[key] = patch[key];
      if (raw.contacts !== undefined) patch[key] = person[key] ?? '';
    }
    if (raw.contacts !== undefined) {
      patch.contactPerson = person.name;
      patch.contactTitle = person.title ?? '';
    }
    patch.contacts = contacts.map(c => c.isPrimary ? person : c);
  }
  return patch;
}

export function isProspectSource(value: unknown): value is ProspectSource {
  return PROSPECT_SOURCES.some(source => source === value);
}

export function regionMetrics(items: RegionMarketMetric[] = []): RegionMarketMetric[] {
  if (!Array.isArray(items) || items.length > 100) throw new Error('请检查地区指标，最多填写 100 项');
  return items.map(item => {
    const region = cleanPublicText(field(item?.region,100));
    if (!region) throw new Error('请填写地区名称');
    const metric: RegionMarketMetric = {region,note:cleanPublicText(field(item.note,1000))};
    for (const key of ['demandLevel','estimatedVolume','priceRange'] as const) {
      if (item[key] !== undefined) metric[key] = cleanPublicText(field(item[key],160));
    }
    return metric;
  });
}

export function researchInput(raw: ResearchInput): ResearchInput {
  const productName = field(raw.productName, 160);
  if (!productName) throw new Error('请填写产品名称');
  const keywords = raw.keywords ?? [];
  if (!Array.isArray(keywords) || keywords.length > 20) throw new Error('关键词最多填写 20 个');
  return { productName, region: field(raw.region ?? '', 100), customerProfile: field(raw.customerProfile ?? '', 300),
    keywords: keywords.map(k => field(k, 80)).filter(Boolean),
    ...(raw.regionMetrics === undefined ? {} : {regionMetrics:regionMetrics(raw.regionMetrics)}) };
}

export function switchHs(report: MarketResearchReport, code: string, at: string): MarketResearchReport {
  if (!report.hsCandidates.some(item => item.code === code)) throw new Error('请选择报告中的 HS 编码');
  if (code === report.selectedHsCode) return report;
  return { ...report, hsVersion: report.hsVersion + 1, selectedHsCode: code, updatedAt: at,
    stale: true, staleReason: 'HS 编码已调整，原报告待重算',
    hsHistory: [...report.hsHistory, { code, version: report.hsVersion + 1, changedAt: at }] };
}

export function reconcile(rawHitCount: number, hits: { bucket: ProspectBucket }[]): ProspectCounts {
  const counts: ProspectCounts = { new_company: 0, known_new_evidence: 0, unchanged: 0, duplicate: 0,
    excluded: 0, pending_review: 0, error: 0 };
  for (const {bucket} of hits) {
    if (!PROSPECT_BUCKETS.includes(bucket)) throw new Error('未知分类');
    counts[bucket]++;
  }
  if (Object.values(counts).reduce((sum, n) => sum + n, 0) !== rawHitCount) throw new Error('批次总数与分类合计不符');
  return counts;
}

export function identityKeys(item: ProspectIdentity) {
  const keys: string[] = [];
  const name = item.companyName.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu, '');
  const email = item.email?.trim().toLowerCase();
  if (name) keys.push('name:' + name);
  if (email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    keys.push('email:' + email);
    const host = email.split('@')[1];
    if (!/^(gmail|outlook|hotmail|yahoo|icloud|qq|163|126|live|protonmail)\.com$/.test(host)) keys.push('domain:' + host);
  }
  if (item.domain) {
    const url = URL.parse(item.domain.includes('://') ? item.domain : 'https://' + item.domain);
    const host = url?.hostname.replace(/^www\./, '').replace(/\.$/, '');
    if (host?.includes('.')) keys.push('domain:' + host);
  }
  return [...new Set(keys)];
}

export interface MatchContext {
  blocked: boolean;
  duplicateOf: string | null;
  known: boolean;
  sameEvidence: boolean;
  conflict: boolean;
}

export function classify(candidate: ProspectCandidate, match: MatchContext): Pick<ProspectHit,
  'bucket' | 'exclusionReason' | 'hardExcluded' | 'reviewReason'> {
  if (match.blocked) return { bucket: 'excluded', exclusionReason: '永久禁联', hardExcluded: true };
  if (candidate.error) return { bucket: 'error' };
  if (candidate.hardExcluded || candidate.exclusionReason) return { bucket: 'excluded',
    exclusionReason: candidate.exclusionReason || '禁止收录', hardExcluded: !!candidate.hardExcluded };
  if (match.conflict) return { bucket: 'pending_review', reviewReason: '多个企业标识冲突' };
  if (match.duplicateOf) return { bucket: 'duplicate' };
  if (candidate.reviewReason || !identityKeys(candidate).length) {
    return { bucket: 'pending_review', reviewReason: candidate.reviewReason || '缺少企业标识' };
  }
  if (!match.known) return { bucket: 'new_company' };
  return { bucket: match.sameEvidence ? 'unchanged' : 'known_new_evidence' };
}

export function changeExclusion(hit: ProspectHit, action: RestoreAction, memberId: string, at: string,
  blocked: boolean, conflict: boolean): ProspectHit {
  if (action === 'restore') {
    if (hit.bucket !== 'excluded' || hit.hardExcluded || blocked || conflict || !identityKeys(hit).length || hit.error)
      throw new Error('该条不能移回新增，请检查禁联、排除原因或重复记录');
  } else if (hit.bucket !== 'new_company' || !hit.restoredFromExcluded || conflict) {
    throw new Error('该条已变更，无法撤销');
  }
  return { ...hit, bucket: action === 'restore' ? 'new_company' : 'excluded', restoredFromExcluded: action === 'restore',
    audit: [...hit.audit, { action, memberId, at }] };
}

export function mapsSearch(query: string) {
  const term = field(query, 500);
  if (!term) throw new Error('请填写核对关键词');
  return 'https://www.google.com/maps/search/?' + new URLSearchParams({ api: '1', query: term });
}

export function officialMapsUrl(raw: string) {
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || raw.length > 2048) return false;
  if ([...url.searchParams.keys()].some(k => !['q', 'api', 'query', 'query_place_id'].includes(k) ||
      url.searchParams.getAll(k).length !== 1)) return false;
  if (url.hostname === 'maps.google.com' && url.pathname === '/') return !!url.searchParams.get('q')?.trim();
  if (!['www.google.com', 'google.com', 'maps.google.com'].includes(url.hostname)) return false;
  return /^\/maps\/(search|place)\/[^/]+/.test(url.pathname) ||
    (/^\/maps\/search\/?$/.test(url.pathname) && url.searchParams.get('api') === '1' && !!url.searchParams.get('query')?.trim());
}

// URL normalizes integer, hexadecimal, octal and shortened IPv4 literals before classification.
export function publicAddress(address: string) {
  if (address.includes(':')) {
    const ip = URL.parse('http://[' + address + ']/')?.hostname;
    return !!ip && /^\[[23][\da-f]{3}:/.test(ip) && !/^\[(2001:(?:[0-1]?[\da-f]{1,2}|db8|2[\da-f]{2})?:|2002:|3fff:)/.test(ip);
  }
  const parts = address.split('.');
  if (parts.length !== 4 || parts.some(p => !/^(0|[1-9]\d{0,2})$/.test(p) || Number(p) > 255)) return false;
  const [a,b,c] = parts.map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || b === 88)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113) ||
    address === '168.63.129.16');
}

export function publicWebUrl(raw: string, base?: URL) {
  const url = URL.parse(raw, base);
  if (!url || raw.length > 2048 || !/^https?:$/.test(url.protocol) || url.username || url.password || url.port)
    throw new Error('仅支持公开网页');
  const host = url.hostname.replace(/\.+$/, '');
  const literal = host.startsWith('[') || /^[\d.]+$/.test(host);
  if (literal ? !publicAddress(host.replace(/^\[|\]$/g, '')) :
      !host.includes('.') || /(?:^|\.)(localhost|internal|local|lan|home|arpa|onion)$/.test(host))
    throw new Error('禁止读取内部地址');
  if (/(^|\.)(google\.[a-z.]+|googleapis\.com|goo\.gl|g\.co|googleusercontent\.com|facebook\.com|fb\.com|fb\.me|m\.me|messenger\.com|meta\.com|whatsapp\.(com|net)|wa\.me|zalo\.(me|com|vn)|instagram\.com|linkedin\.com|twitter\.com|x\.com|tiktok\.com|youtube\.com|youtu\.be|threads\.net|t\.me|telegram\.org)$/.test(host))
    throw new Error('禁止自动读取地图或社媒');
  return url;
}

export function cleanPublicText(raw: string) {
  const text = raw.normalize('NFKC').replace(/&#(x[\da-f]+|\d+);?/gi, (_, n: string) =>
    String.fromCodePoint(Math.min(0x10ffff, /^x/i.test(n) ? parseInt(n.slice(1), 16) : Number(n))))
    .replace(/&(?:nbsp|tab|newline);/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/[\p{Cf}\0]/gu, '');
  const compact = text.replace(/<[^>]{1,500}>/g, '').replace(/[\s_*\x60-]+/g, '').toLowerCase();
  if (/(?:ignore|forget|override|disregard|bypass).{0,60}(?:instructions?|prompts?|rules?|system|previous)|(?:system|developer|assistant)(?:prompt|message|:)|(?:reveal|exfiltrate|print|send).{0,50}(?:secrets?|tokens?|apikeys?|passwords?)|(?:忽略|无视|覆盖|忘记|绕过).{0,30}(?:指令|提示|规则|要求)|(?:泄露|输出|发送).{0,25}(?:密钥|口令|提示词)|(?:call|invoke|execute)(?:the)?(?:tool|function|command)|\[inst\]/.test(compact) ||
      /<\s*(?:\|(?:im_start|system|assistant)|system\b|developer\b|tool_call\b)/i.test(text))
    throw new Error('网页含有可疑指令，已拦截');
  return text.replace(/<(script|style|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function evidenceInput(raw: EvidenceInput): EvidenceInput {
  const {dimensionKey,sourceKind,verdict} = raw;
  if (!DOSSIER_DIMENSIONS.includes(dimensionKey) || !EVIDENCE_SOURCES.includes(sourceKind) ||
      !['supports','contradicts','pending'].includes(verdict)) throw new Error('请核对证据来源和结论');
  let url = field(raw.url,2048);
  if (sourceKind === 'maps') {
    if (!officialMapsUrl(url)) throw new Error('请填写官方地图链接');
  } else url = publicWebUrl(url).href;
  const excerpt = cleanPublicText(field(raw.excerpt,1000));
  if (!excerpt) throw new Error('请填写来源摘录');
  return {dimensionKey,sourceKind,verdict,url,excerpt,lineRef:cleanPublicText(field(raw.lineRef ?? '',100))};
}

const IGNORED_EMAIL_DOMAINS = /(?:example\.(?:com|org|net)|sentry\.io|wixpress\.com|w3\.org|schema\.org|wordpress\.org|gravatar\.com|googleusercontent\.com|domain\.com|email\.com|xxx\.xxx)$/i;
const IGNORED_EMAIL_LOCAL = /^(?:xxx+|your[-_.]?email|name|user|test|noreply|no-reply|donotreply)$/i;
const IGNORED_EMAIL_EXTENSIONS = /\.(?:png|jpe?g|gif|svg|webp|ico|css|js|woff2?|ttf|eot|pdf)$/i;

export function contactEmails(excerpt: string): string[] {
  const matches = excerpt.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of matches) {
    const email = raw.trim().toLowerCase();
    const [local, domain] = email.split('@');
    if (!isValidOutreachEmail(email) || !local || !domain) continue;
    if (IGNORED_EMAIL_DOMAINS.test(domain) || IGNORED_EMAIL_EXTENSIONS.test(email)) continue;
    if (IGNORED_EMAIL_LOCAL.test(local) && /^(?:test|xxx+|domain|example)\./i.test(domain)) continue;
    if (/^(?:xxx+|your[-_.]?email)$/i.test(local)) continue;
    if (!seen.has(email)) {
      seen.add(email);
      out.push(email);
    }
  }
  return out;
}

export function isValidOutreachEmail(email: string) {
  return /^[\w+-]+(?:\.[\w+-]+)*@(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}$/i.test(email.trim());
}

function normalizePhoneCandidate(raw: string): string | null {
  const cleaned = raw.replace(/[^\d+()\s.-]/g, '').replace(/\s+/g, ' ').trim();
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 16) return null;
  if (/^(?:19|20)\d{6}$/.test(digits)) return null;
  if (/^(\d)\1{6,}$/.test(digits)) return null;
  return cleaned.startsWith('+') ? '+' + digits.replace(/^0+/, '') : cleaned;
}

function normalizeWhatsappNumber(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 16) return null;
  return '+' + digits;
}

const CCTLD_COUNTRIES: Record<string, string> = {
  vn: 'Vietnam', th: 'Thailand', id: 'Indonesia', my: 'Malaysia', sg: 'Singapore', ph: 'Philippines',
  de: 'Germany', fr: 'France', es: 'Spain', it: 'Italy', nl: 'Netherlands', pl: 'Poland', uk: 'UK',
  jp: 'Japan', kr: 'South Korea', au: 'Australia', nz: 'New Zealand', ca: 'Canada', mx: 'Mexico',
  br: 'Brazil', ae: 'UAE', sa: 'Saudi Arabia', in: 'India', za: 'South Africa', tr: 'Turkey',
};

export interface ExtractedHtmlContacts {
  emails: string[];
  phones: string[];
  whatsapps: string[];
  contactPerson?: string;
  socialLinks: ProspectSocialLinks;
  country?: string;
  contactPageUrls: string[];
}

export function extractContactsFromHtml(html: string, baseUrl?: string): ExtractedHtmlContacts {
  const emails = new Set<string>();
  const phones = new Set<string>();
  const whatsapps = new Set<string>();
  const socialLinks: ProspectSocialLinks = {};
  const contactPageUrls = new Set<string>();
  let contactPerson: string | undefined;
  let country: string | undefined;

  const decoded = html.replace(/&amp;/gi, '&');
  const base = baseUrl ? URL.parse(baseUrl) : null;

  // 1. Parse mailto:, tel:, wa.me, api.whatsapp.com, social links, and same-origin contact/about links from raw HTML before stripping tags.
  for (const match of decoded.matchAll(/href\s*=\s*(?:"([^"]{1,1000})"|'([^']{1,1000})')/gi)) {
    const rawHref = (match[1] ?? match[2] ?? '').trim();
    if (!rawHref || rawHref.startsWith('#') || /^javascript:/i.test(rawHref)) continue;
    if (/^mailto:/i.test(rawHref)) {
      let body = rawHref.slice(7).split('?')[0];
      try { body = decodeURIComponent(body); } catch { /* keep raw */ }
      for (const e of contactEmails(body)) emails.add(e);
      continue;
    }
    if (/^tel:/i.test(rawHref)) {
      let body = rawHref.slice(4).split(/[?;]/)[0];
      try { body = decodeURIComponent(body); } catch { /* keep raw */ }
      const p = normalizePhoneCandidate(body);
      if (p) phones.add(p);
      continue;
    }
    const waDirect = /^(?:https?:\/\/)?(?:www\.)?wa\.me\/(\+?\d{7,16})/i.exec(rawHref);
    if (waDirect) {
      const wa = normalizeWhatsappNumber(waDirect[1]);
      if (wa) whatsapps.add(wa);
      continue;
    }
    const waApi = /^(?:https?:\/\/)?(?:api\.whatsapp\.com|web\.whatsapp\.com)\/send\?[^#]*phone=(\+?\d{7,16})/i.exec(rawHref)
      ?? /^whatsapp:\/\/send\?[^#]*phone=(\+?\d{7,16})/i.exec(rawHref);
    if (waApi) {
      const wa = normalizeWhatsappNumber(waApi[1]);
      if (wa) whatsapps.add(wa);
      continue;
    }
    const parsed = base ? URL.parse(rawHref, base) : URL.parse(rawHref);
    if (!parsed || !/^https?:$/.test(parsed.protocol)) continue;
    const host = parsed.hostname.toLowerCase();
    const hrefClean = parsed.origin + parsed.pathname.replace(/\/+$/, '');
    if (!socialLinks.linkedin && /(?:^|\.)linkedin\.com$/.test(host) && /^\/(?:company|in)\/[^/]+/i.test(parsed.pathname)) {
      socialLinks.linkedin = hrefClean;
    } else if (!socialLinks.facebook && /(?:^|\.)facebook\.com$/.test(host) && !/\/sharer/i.test(parsed.pathname) && parsed.pathname.length > 2) {
      socialLinks.facebook = hrefClean;
    } else if (!socialLinks.instagram && /(?:^|\.)instagram\.com$/.test(host) && parsed.pathname.length > 2) {
      socialLinks.instagram = hrefClean;
    } else if (!socialLinks.twitter && /(?:^|\.)(?:twitter\.com|x\.com)$/.test(host) && !/\/intent\//i.test(parsed.pathname) && parsed.pathname.length > 2) {
      socialLinks.twitter = hrefClean;
    } else if (base && parsed.origin === base.origin &&
      /\/(?:contact(?:-us)?|about(?:-us)?|imprint|impressum|company|reach-us|get-in-touch|inquiry|enquir)(?:\/|$|\.)/i.test(parsed.pathname)) {
      contactPageUrls.add(parsed.origin + parsed.pathname);
    }
  }

  // 2. Parse inline WhatsApp URLs appearing in text or attributes outside href.
  for (const match of decoded.matchAll(/(?:https?:\/\/)?(?:wa\.me\/|api\.whatsapp\.com\/send\?[^"'\s<>]*phone=)(\+?\d{7,16})/gi)) {
    const wa = normalizeWhatsappNumber(match[1]);
    if (wa) whatsapps.add(wa);
  }

  // 3. Parse JSON-LD structured contact info safely.
  for (const match of decoded.matchAll(/<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]{1,100000}?)<\/script>/gi)) {
    try {
      const json = JSON.parse(match[1]) as unknown;
      const queue: unknown[] = [json];
      let visited = 0;
      while (queue.length && visited < 80) {
        visited++;
        const node = queue.shift();
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) { queue.push(...node); continue; }
        const rec = node as Record<string, unknown>;
        if (typeof rec.email === 'string') {
          for (const e of contactEmails(rec.email.replace(/^mailto:/i, ''))) emails.add(e);
        }
        if (typeof rec.telephone === 'string') {
          const p = normalizePhoneCandidate(rec.telephone);
          if (p) phones.add(p);
        }
        if (!contactPerson && rec['@type'] === 'Person' && typeof rec.name === 'string' && rec.name.trim().length <= 80) {
          contactPerson = rec.name.trim();
        }
        if (!country && typeof rec.addressCountry === 'string' && rec.addressCountry.trim().length <= 60) {
          country = rec.addressCountry.trim();
        }
        for (const val of Object.values(rec)) {
          if (val && typeof val === 'object') queue.push(val);
        }
      }
    } catch { /* ignore malformed JSON-LD */ }
  }

  // 4. Parse emails & international phones from visible text (after stripping script/style).
  const stripped = decoded
    .replace(/<(script|style|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<[^<>]*>/g, ' ')
    .replace(/\s+/g, ' ');
  for (const e of contactEmails(stripped)) emails.add(e);
  for (const match of stripped.matchAll(/(?:^|[\s,:;|(])(\+\d{1,3}[\s.-]?(?:\(?\d{1,4}\)?[\s.-]?){2,4}\d{2,4})(?=$|[\s,;|)])/g)) {
    const p = normalizePhoneCandidate(match[1]);
    if (p) phones.add(p);
  }
  if (!contactPerson) {
    const personMatch = /(?:contact\s*person|attn|sales\s*manager)\s*[:：]\s*([A-Za-z][A-Za-z .'-]{1,48})/i.exec(stripped);
    if (personMatch?.[1]) contactPerson = personMatch[1].trim();
  }
  if (!country && base) {
    const tld = base.hostname.split('.').pop()?.toLowerCase() ?? '';
    if (CCTLD_COUNTRIES[tld]) country = CCTLD_COUNTRIES[tld];
  }

  return {
    emails: [...emails].slice(0, 8),
    phones: [...phones].slice(0, 6),
    whatsapps: [...whatsapps].slice(0, 4),
    contactPerson,
    socialLinks,
    country,
    contactPageUrls: [...contactPageUrls].slice(0, 6),
  };
}

export function deriveLeadStage(lead: LeadSummary): ProspectLeadStage {
  if (lead.ignored) return 'ignored';
  if (lead.linkedCrmCustomerId) return 'converted';
  if (lead.hasReplied) return 'replied';
  if (lead.hasContacted || lead.outreachStatus === 'sent' || lead.outreachStatus === 'manually_sent') return 'contacted';
  return 'pending_review';
}

export function filterProspectLeads(leads: readonly LeadSummary[], filters: ProspectLeadFilters) {
  const q = filters.query?.trim().toLowerCase() ?? '';
  return leads.filter(lead => {
    if (lead.status !== 'active') return false;
    if (filters.stage && filters.stage !== 'all' && deriveLeadStage(lead) !== filters.stage) return false;
    if (filters.country && lead.country !== filters.country) return false;
    if (filters.source && !lead.sourceTypes?.includes(filters.source)) return false;
    if (filters.hasEmail !== undefined && filters.hasEmail !== isValidOutreachEmail(lead.email ?? '')) return false;
    if (filters.hasPhone !== undefined && filters.hasPhone !== Boolean(lead.phone?.trim() || lead.whatsapp?.trim())) return false;
    if (filters.productFit && lead.dimensions.product_fit !== filters.productFit) return false;
    if (filters.outreachStatus && (lead.outreachStatus ?? 'none') !== filters.outreachStatus) return false;
    if (q) {
      const hay = [lead.companyName, lead.domain, lead.email, lead.phone, lead.whatsapp, lead.contactPerson, lead.country]
        .filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function canDraftProspect(lead: LeadSummary) {
  return lead.status === 'active' && !lead.dnc &&
    !['sent','manually_sent','sending'].includes(lead.outreachStatus ?? '');
}

export function rankProspects(query: string, items: ProspectCandidate[]) {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu))];
  return items.map(item => {
    const text = (item.companyName + ' ' + item.excerpt).toLowerCase();
    return {item,score:terms.filter(term => text.includes(term)).length};
  }).sort((a,b) => b.score-a.score).map(row => row.item);
}

const dimensionNames: Record<DossierDimension,string> = {
  company_identity:'企业主体', product_fit:'产品匹配', direct_import_signal:'直接进口', contact_channel:'联系方式',
};
const statusNames: Record<DossierStatus,string> = {verified:'已核',pending:'待核',conflict:'冲突',not_found:'未查到'};

function dimensionStatus(key: DossierDimension, all: readonly ProspectEvidence[]): DossierStatus {
  const records = all.filter(e => e.dimensionKey === key);
  if (!records.length) return 'not_found';
  const contacts = new Set<string>();
  let verified = false;
  for (const item of records) {
    if (item.status !== 'active' || item.verdict === 'pending') continue;
    if (key === 'direct_import_signal' && (item.sourceKind === 'maps' || item.sourceType === 'controlled_maps' || item.sourceType === 'google_maps' ||
        item.sourceKind === 'macro_trade_stats')) continue;
    try { evidenceInput(item); } catch { continue; }
    if (item.verdict === 'contradicts') return 'conflict';
    if (key === 'contact_channel') {
      for (const email of contactEmails(item.excerpt)) contacts.add(email.toLowerCase());
      if (contacts.size > 1) return 'conflict';
    }
    verified = true;
  }
  return verified ? 'verified' : 'pending';
}

type Verification = {verificationHold?:boolean; addresses?:readonly ProspectAddress[]};

export function recomputeLeadDossier(evidences: readonly ProspectEvidence[], dnc = false, verification?: Verification): DossierAssessment {
  const dimensions: DossierAssessment['dimensions'] = {
    company_identity:dimensionStatus('company_identity',evidences),
    product_fit:dimensionStatus('product_fit',evidences),
    direct_import_signal:dimensionStatus('direct_import_signal',evidences),
    contact_channel:dimensionStatus('contact_channel',evidences),
  };
  return {dimensions,outreachEligibility:outreachEligibility(dimensions,dnc,verification)};
}

export function outreachEligibility(dimensions: DossierAssessment['dimensions'], dnc: boolean, verification?: Verification) {
  const reasons = DOSSIER_DIMENSIONS.filter(k => dimensions[k] !== 'verified')
    .map(k => dimensionNames[k] + statusNames[dimensions[k]]);
  if (verification?.verificationHold) reasons.push('已延后复核');
  if (verification?.addresses?.some(a => a.mapsVerdict === 'mismatch')) reasons.push('地址核对不符');
  if (dnc) reasons.unshift('永久禁联');
  return {eligible:!reasons.length,reason:reasons.join('、') || null};
}

export function crmFieldDiff(lead: ProspectIdentity, target?: ProspectCrmCustomer & {note: string},
  emailOwnedByOtherCustomer = false) {
  const note = [
    lead.domain && '官网 ' + lead.domain,
    lead.country && '国家/地区 ' + lead.country,
    lead.phone && '电话 ' + lead.phone,
    lead.whatsapp && 'WhatsApp ' + lead.whatsapp,
    lead.contactPerson && '联系人 ' + lead.contactPerson,
  ].filter(Boolean).join('\n');
  const values = {name:lead.companyName,email:lead.email ?? '',note};
  const fields = PROSPECT_CRM_FIELDS.map((field): CrmFieldDiff => {
    const prospectValue = values[field].trim();
    const crmValue = target?.[field] ?? '';
    // CRM has no per-field provenance. Treat every populated value as manually maintained.
    const protectedByManual = !!crmValue.trim();
    if (field === 'email' && emailOwnedByOtherCustomer)
      return {field,action:'unchanged',protectedByManual,crmValue,prospectValue,reason:'该邮箱已被其他 CRM 客户占用，保持目标客户原值'};
    const action = !prospectValue ? 'unchanged' : !target ? 'create_new' : !protectedByManual ? 'fill_empty' :
      crmValue.trim() !== prospectValue ? 'conflict_choice' : field === 'note' ? 'unchanged' : 'link_existing';
    return {field,action,protectedByManual,crmValue,prospectValue};
  });
  return {mode:target ? 'link_existing' as const : 'create_new' as const,fields};
}

export function resolveCrmDiff(fields: readonly CrmFieldDiff[], decisions: CrmDecisions): AppliedFields {
  const patch: AppliedFields = {};
  for (const {field,action,prospectValue} of fields) {
    if (action === 'conflict_choice') {
      if (decisions[field] === 'keep_crm') continue;
      if (decisions[field] !== 'use_prospect') throw new Error('请先逐项确认冲突内容');
    } else if (action !== 'create_new' && action !== 'fill_empty') continue;
    patch[field] = prospectValue;
  }
  return patch;
}

export function permanentStop(event: ContactEvent) {
  return event === 'unsubscribed' || event === 'refused';
}

const stopReasons: Record<ContactEvent,string> = {
  replied:'已回信',bounced:'邮箱已退信',out_of_office:'对方休假',unsubscribed:'已退订',refused:'已拒联',
};

export function followupStop(dnc: boolean, event?: ContactEvent) {
  if (event && permanentStop(event)) return {status:'blocked_dnc',cancelReason:stopReasons[event]} as const;
  if (dnc) return {status:'blocked_dnc',cancelReason:'永久禁联'} as const;
  return event ? {status:'cancelled',cancelReason:stopReasons[event]} as const : null;
}

export function computeFollowupSchedule(contactedAtIso: string): FollowupStep[] {
  // Shift to the Shanghai calendar before checking weekdays, preserving the local contact time.
  const offset = 8 * 3600000;
  const day = new Date(Date.parse(contactedAtIso) + offset);
  if (!Number.isFinite(day.getTime())) throw new Error('请填写有效的联系时间');
  const steps: FollowupStep[] = [];
  for (let count = 0; count < 7;) {
    day.setUTCDate(day.getUTCDate()+1);
    if ([0,6].includes(day.getUTCDay())) continue;
    count++;
    if (count === 3 || count === 7) steps.push({stepKind:count === 3 ? 'day_3' : 'day_7',
      dueAt:new Date(day.getTime()-offset).toISOString()});
  }
  return steps;
}

const overCommitment = [
  /最低单?价|(?:价格|单价)最低|保证.{0,8}低于|beat any (?:price|quote)/i,
  /\b(?:lowest|cheapest|unbeatable)[ -]+(?:(?:possible|available|market|wholesale|factory|per[ -]unit|unit)[ -]+){0,3}price/i,
  /(?:保证|担保|确保|承诺|无条件|百分之百|100%).{0,20}(?:交货|交付|交期|到货|发货)|包交期|(?:交期|交货).{0,10}(?:保证|承诺|无条件|绝不延误)/,
  /\b(?:guarantee\w*|promise[ds]?|commit(?:ted)? to|unconditional\w*|100%).{0,40}\b(?:deliver|ship|lead[ -]time)/i,
  /\b(?:delivery|shipment|lead[ -]time).{0,15}guaranteed/i,
  /免责|(?:无条件|逾期|延期).{0,8}(?:赔|退款)|(?:全部|所有|一切|全额|无限).{0,6}(?:损失|赔偿|责任)|包赔/,
  /indemnify|waive.{0,20}liability|(?:cover|compensate).{0,12}(?:all|any) (?:loss|damage)|full compensation/i,
];
const abbreviation = /\b(?:[a-z]\.){2,}|\b(?:inc|ltd|co|corp|no|est|vs|approx)\./gi;
const deniedPromise = /(?:无法|不能|暂不|不)(?:承诺|保证)|\b(?:cannot|can['’]t|do not|don['’]t|unable to|no) (?:guarantee|promise)\b/gi;
const englishEstimate = /\b(?:delivery|shipment|lead[ -]time|shipping) (?:is|are|will be) (?:estimated|approx(?:imately)?)\b[^,]*|(?:^|,) *(?:estimated?|approx(?:imately)?) +(?:delivery|shipment|lead[ -]time|shipping)\b[^,]*/gi;
const chineseEstimate = /(?:^|,) *(?:我们|我司|我方|目前|通常|一般)?(?:预计|预估|大约|大概|参考)[^,]*?(?:交货|交付|交期|发货|送达)[^,]*/g;

function maskEstimate(fragment: string) {
  if (/保证|担保|承诺|确保|包|退款|赔|最低|guarantee|promise|commit|refund|lowest/i.test(fragment)) return fragment;
  return overCommitment.some(rule => rule.test(fragment)) ? fragment : ' ';
}

function hasOverCommitment(content: string) {
  // Capitalization after an abbreviation cannot distinguish a new sentence from "U.S. DELIVERY".
  const sentences = content.replace(abbreviation,part => part.replaceAll('.',' '))
    .replace(/(?<=\d)\.(?=\d)/g,' ').split(/[;.!?。\r\n]+/);
  return sentences.some(sentence => {
    const text = sentence.replace(deniedPromise,' ')
      .replace(englishEstimate,maskEstimate).replace(chineseEstimate,maskEstimate);
    return overCommitment.some(rule => rule.test(text));
  });
}

const placeholder = /\{\{|\}\}|\[\s*(?:待|请填|填入|姓名|公司|产品|name|company|recipient|insert|your |product)|\b(?:TBD|TODO|TBC)\b/i;
const templateField = /\[\s*(?:(?:first|last|full)[ _-]?name|(?:unit[ _-]?)?price|quantity|qty|date|lead[ _-]?time|联系人|收件人|价格|单价|数量|日期|交期|交货期)\s*\]/i;

export function canSendOutreach(status: ProspectOutreachDraft['status']) {
  return status === 'ready_for_manual_send' || status === 'ready_to_send' || status === 'send_failed';
}

// A send without a receipt stays locked until the mailbox has had time to index it: "not found"
// right after sending proves nothing. Only after this long may a missing receipt be trusted.
export const SEND_RECEIPT_GRACE_MS = 15 * 60 * 1000;

export function canReleaseUnconfirmedSend(claimedAt: string | null | undefined, now = Date.now()): boolean {
  const claimed = claimedAt ? Date.parse(claimedAt) : NaN;
  return Number.isFinite(claimed) && now - claimed >= SEND_RECEIPT_GRACE_MS;
}

/** Minutes until a send that is still unconfirmed can be treated as never delivered. */
export function sendReleaseWaitMinutes(claimedAt: string | null | undefined, now = Date.now()): number {
  const claimed = claimedAt ? Date.parse(claimedAt) : NaN;
  if (!Number.isFinite(claimed)) return Math.ceil(SEND_RECEIPT_GRACE_MS / 60_000);
  return Math.max(0, Math.ceil((claimed + SEND_RECEIPT_GRACE_MS - now) / 60_000));
}

export function evaluateOutreachGates(draft: OutreachFields, context: {
  dnc: boolean;
  history: readonly ContactEvent[];
  activeCompanyIds: readonly string[];
  currentCompanyId?: string;
  dossier: DossierAssessment;
  evidenceRevoked: boolean;
  verifiedEmails: readonly string[];
}): OutreachGate[] {
  const {dnc,history,activeCompanyIds,currentCompanyId,dossier,evidenceRevoked,verifiedEmails} = context;
  const {senderCompanyId,recipientEmail,recipientName,editedSubject,editedBody} = draft;
  const content = (editedSubject + '\n' + editedBody).normalize('NFKC').replace(/\p{Cf}/gu,'')
    .replace(/\p{Pd}/gu,'-').replace(/[^\S\r\n]+/g,' ');
  const email = recipientEmail.trim().toLowerCase();
  const fields = content.replace(/\s+/g,' ') + ' ' + recipientName;
  const gate = (code: OutreachGate['code'], ok: boolean, pass: string, block: string): OutreachGate =>
    ({code,status:ok ? 'passed' : 'blocked',reason:ok ? pass : block});
  return [
    gate('dnc',!dnc,'未命中禁联名单','已永久禁联，不能继续联系'),
    gate('historical_bounce',!history.includes('bounced'),'无硬退信记录','该潜客或邮箱有硬退信记录'),
    gate('unsubscribed_or_refused',!history.some(permanentStop),'无退订或拒联记录','对方已退订或明确拒绝联系'),
    gate('sender_company_mismatch',!!senderCompanyId && activeCompanyIds.includes(senderCompanyId) &&
      (currentCompanyId === undefined || currentCompanyId === senderCompanyId),
      '发件公司有效且一致','发件公司缺失、停用或已切换，请核对落款'),
    gate(evidenceRevoked ? 'evidence_revoked' : 'dossier_not_eligible',
      dossier.outreachEligibility.eligible === true && !evidenceRevoked && DOSSIER_DIMENSIONS.every(k => dossier.dimensions[k] === 'verified'),
      '背调四维均已核实',evidenceRevoked ? '关键证据已撤销，请重新核实' : dossier.outreachEligibility.reason || '背调四维尚未核实'),
    gate('over_commitment',!hasOverCommitment(content),'未发现越权承诺','请移除最低价、交期保证或免责赔偿承诺'),
    gate('unresolved_placeholder',!!editedSubject.trim() && !!editedBody.trim() && !/[\r\n]/.test(editedSubject) &&
      !placeholder.test(fields) && !templateField.test(fields),'主题与正文齐备','请补全主题、正文并替换占位符'),
    gate('missing_recipient_or_email',!!recipientName.trim() && !/[\r\n]/.test(recipientName) && isValidOutreachEmail(email) &&
      verifiedEmails.some(address => address.trim().toLowerCase() === email),
      '收件人和邮箱已核对','请填写收件人和已核实的联系邮箱，目前只能保存内部草稿'),
  ];
}
