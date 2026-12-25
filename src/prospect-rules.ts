import { DOSSIER_DIMENSIONS, EVIDENCE_SOURCES, PROSPECT_BUCKETS, PROSPECT_CRM_FIELDS,
  type AppliedFields, type CrmDecisions, type CrmFieldDiff, type DossierAssessment, type DossierDimension,
  type DossierStatus, type EvidenceInput, type ProspectCrmCustomer, type ProspectEvidence,
  type MarketResearchReport, type ProspectBucket, type ProspectCandidate,
  type ProspectCounts, type ProspectHit, type ProspectIdentity, type ResearchInput, type RestoreAction } from './prospect-types.ts';

function field(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max || /[\0\ud800-\udfff]/u.test(value)) throw new Error('请检查输入内容');
  return value.trim();
}

export function researchInput(raw: ResearchInput): ResearchInput {
  const productName = field(raw.productName, 160);
  if (!productName) throw new Error('请填写产品名称');
  const keywords = raw.keywords ?? [];
  if (!Array.isArray(keywords) || keywords.length > 20) throw new Error('关键词最多填写 20 个');
  return { productName, region: field(raw.region ?? '', 100), customerProfile: field(raw.customerProfile ?? '', 300),
    keywords: keywords.map(k => field(k, 80)).filter(Boolean) };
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

export function contactEmails(excerpt: string): string[] {
  return excerpt.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) ?? [];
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
    if (key === 'direct_import_signal' && (item.sourceKind === 'maps' || item.sourceType === 'controlled_maps' ||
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

export function recomputeLeadDossier(evidences: readonly ProspectEvidence[], dnc = false): DossierAssessment {
  const dimensions: DossierAssessment['dimensions'] = {
    company_identity:dimensionStatus('company_identity',evidences),
    product_fit:dimensionStatus('product_fit',evidences),
    direct_import_signal:dimensionStatus('direct_import_signal',evidences),
    contact_channel:dimensionStatus('contact_channel',evidences),
  };
  return {dimensions,outreachEligibility:outreachEligibility(dimensions,dnc)};
}

export function outreachEligibility(dimensions: DossierAssessment['dimensions'], dnc: boolean) {
  const reasons = DOSSIER_DIMENSIONS.filter(k => dimensions[k] !== 'verified')
    .map(k => dimensionNames[k] + statusNames[dimensions[k]]);
  if (dnc) reasons.unshift('永久禁联');
  return {eligible:!reasons.length,reason:reasons.join('、') || null};
}

export function crmFieldDiff(lead: ProspectIdentity, target?: ProspectCrmCustomer & {note: string},
  emailOwnedByOtherCustomer = false) {
  const note = [lead.domain && '官网 ' + lead.domain,lead.country && '国家/地区 ' + lead.country].filter(Boolean).join('\n');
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
