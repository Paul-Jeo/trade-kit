import { lookup } from 'node:dns/promises';
import { get as httpGet, request as httpRequest } from 'node:http';
import { get as httpsGet, request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { Duplex } from 'node:stream';
import { inflateSync, gunzipSync } from 'node:zlib';
import {
  cleanPublicText,
  extractContactsFromHtml,
  officialMapsUrl,
  publicAddress,
  publicWebUrl,
  type ExtractedHtmlContacts,
} from '../../src/prospect-rules.ts';
import type { LeadEnrichmentStatus, ProspectCandidate, ProspectQuery, ProspectSocialLinks } from '../../src/prospect-types.ts';

export interface Page { body: string; location?: string }
export interface Transport {
  resolve: (host: string) => Promise<string[]>;
  read: (url: URL, address: string, signal: AbortSignal) => Promise<Page>;
}

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_PAGE_BYTES = 1536 * 1024;

function isFakeIpAddress(address: string): boolean {
  return /^198\.1[89]\.\d{1,3}\.\d{1,3}$/.test(address);
}

function allowLocalFakeIp(): boolean {
  if (process.env.PROSPECT_ALLOW_FAKE_IP === '0') return false;
  if (process.env.PROSPECT_ALLOW_FAKE_IP === '1') return true;
  return process.platform === 'darwin' || process.platform === 'win32' || process.env.VELA_STANDALONE === '1';
}

function configuredProxyUrl(targetProtocol: string): URL | null {
  const raw = (
    targetProtocol === 'https:'
      ? process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy
      : process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy
  )?.trim();
  if (!raw) return null;
  const parsed = URL.parse(raw);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) return null;
  return parsed;
}

function decodeBody(buf: Buffer, encoding?: string): string {
  const enc = (encoding ?? '').toLowerCase();
  try {
    if (enc.includes('gzip')) return gunzipSync(buf).toString('utf8');
    if (enc.includes('deflate')) return inflateSync(buf).toString('utf8');
  } catch {
    // Fall back to raw UTF-8 if server sent truncated/malformed compressed bytes.
  }
  return buf.toString('utf8');
}

function collectResponse(res: import('node:http').IncomingMessage, resolve: (p: Page) => void, reject: (e: Error) => void) {
  const status = res.statusCode ?? 0;
  if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
    resolve({ body: '', location: res.headers.location });
    res.destroy();
    return;
  }
  const contentType = res.headers['content-type'] ?? '';
  if (status !== 200 || (contentType && !/^(text\/(html|plain|xml)|application\/(rss\+xml|xml|xhtml\+xml))(;|$)/i.test(contentType))) {
    reject(new Error('网页不可用'));
    res.destroy();
    return;
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    resolve({ body: decodeBody(Buffer.concat(chunks), res.headers['content-encoding']) });
  };
  res.on('error', err => {
    if (settled) return;
    if (bytes > 0) finish();
    else { settled = true; reject(err); }
  });
  res.on('data', (chunk: Buffer) => {
    if (settled) return;
    const remaining = MAX_PAGE_BYTES - bytes;
    if (remaining <= 0) {
      finish();
      res.destroy();
      return;
    }
    if (chunk.length > remaining) {
      chunks.push(chunk.subarray(0, remaining));
      bytes += remaining;
      finish();
      res.destroy();
      return;
    }
    chunks.push(chunk);
    bytes += chunk.length;
  });
  res.on('end', finish);
}

async function readViaProxy(url: URL, proxy: URL, signal: AbortSignal): Promise<Page> {
  const proxyReq = proxy.protocol === 'https:' ? httpsRequest : httpRequest;
  const proxyOpts = { hostname: proxy.hostname.replace(/^\[|\]$/g, ''), port: proxy.port || (proxy.protocol === 'https:' ? 443 : 80), agent: false, signal };
  const auth: Record<string, string> = {};
  if (proxy.username || proxy.password) {
    const creds = decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password);
    auth['Proxy-Authorization'] = 'Basic ' + Buffer.from(creds).toString('base64');
  }
  const reqHeaders = {
    'User-Agent': BROWSER_UA,
    Accept: 'text/html,application/xhtml+xml,text/plain,application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'gzip, deflate',
    Host: url.host,
  };
  if (url.protocol === 'http:') {
    return new Promise((resolve, reject) => {
      const req = proxyReq({ ...proxyOpts, method: 'GET', path: url.href, headers: { ...reqHeaders, ...auth } });
      req.on('error', reject);
      req.on('response', res => collectResponse(res, resolve, reject));
      req.end();
    });
  }
  const authority = url.hostname + ':' + (url.port || '443');
  const socket = await new Promise<Duplex>((resolve, reject) => {
    const req = proxyReq({ ...proxyOpts, method: 'CONNECT', path: authority, headers: { ...auth, Host: authority } });
    req.once('error', reject).once('connect', (res, tunnel) => {
      if (res.statusCode !== 200) {
        tunnel.destroy();
        reject(new Error('网页不可用'));
      } else resolve(tunnel);
    }).end();
  });
  try {
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    return await new Promise<Page>((resolve, reject) => {
      const req = httpsRequest({
        hostname, port: url.port || 443, method: 'GET', path: url.pathname + url.search,
        headers: reqHeaders, signal,
        createConnection: () => tlsConnect({ socket, servername: hostname }),
      });
      req.on('error', reject);
      req.on('response', res => collectResponse(res, resolve, reject));
      req.end();
    });
  } finally {
    socket.destroy();
  }
}

const transport: Transport = {
  resolve: async host => (await lookup(host, { all: true })).map(item => item.address),
  read: (url, address, signal) => {
    const proxy = configuredProxyUrl(url.protocol);
    if (proxy) return readViaProxy(url, proxy, signal);
    return new Promise((resolve, reject) => {
      const get = url.protocol === 'https:' ? httpsGet : httpGet;
      // Keep the original Host and TLS name, but never resolve again or reuse a pooled socket.
      get(url, {
        agent: false, family: isIP(address), signal,
        lookup: (_host, _options, callback) => callback(null, address, isIP(address)),
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,text/plain,application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'gzip, deflate',
        },
      }, res => collectResponse(res, resolve, reject)).on('error', reject);
    });
  },
};

export async function readPublicPage(raw: string, io = transport, options?: { timeoutMs?: number }) {
  let url = publicWebUrl(raw);
  const signal = AbortSignal.timeout(options?.timeoutMs ?? 8000);
  const isDefaultTransport = io === transport;
  for (let hop = 0; hop <= 3; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const usingProxy = isDefaultTransport && Boolean(configuredProxyUrl(url.protocol));
    let address = '';
    if (!usingProxy) {
      const addresses = isIP(host) ? [host] : await io.resolve(host);
      const fakeIpOk = isDefaultTransport && !isIP(host) && allowLocalFakeIp() &&
        addresses.length > 0 && addresses.every(isFakeIpAddress);
      if (!addresses.length || (!addresses.every(publicAddress) && !fakeIpOk)) {
        throw new Error('域名解析到受限地址');
      }
      address = addresses[0];
    }
    signal.throwIfAborted();
    const page = await io.read(url, address, signal);
    if (!page.location) return { url: url.href, text: cleanPublicText(page.body), body: page.body };
    url = publicWebUrl(page.location, url);
  }
  throw new Error('网页跳转过多');
}

export function failedHit(url: string, reason: string): ProspectCandidate {
  return { companyName: '', url, excerpt: '', lineRef: '', enrichmentStatus: 'failed', error: reason };
}

function isLowSignalDirectoryUrl(raw: string): boolean {
  const parsed = URL.parse(raw);
  if (!parsed) return true;
  return /(?:^|\.)(baike\.baidu\.com|zhidao\.baidu\.com|baidu\.com|iciba\.com|youdao\.com|bing\.com|duckduckgo\.com|wikipedia\.org|zhihu\.com)$/i.test(
    parsed.hostname,
  );
}

function decodeDdgLink(rawHref: string): string | null {
  const clean = rawHref.replaceAll('&amp;', '&');
  const parsed = URL.parse(clean.startsWith('//') ? 'https:' + clean : clean, 'https://html.duckduckgo.com');
  if (!parsed) return null;
  if (parsed.hostname.endsWith('duckduckgo.com') && parsed.searchParams.get('uddg')) {
    return parsed.searchParams.get('uddg');
  }
  return /^https?:$/.test(parsed.protocol) ? parsed.href : null;
}

async function searchWithTavily(query: string, apiKey: string): Promise<string[]> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    signal: AbortSignal.timeout(12000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: apiKey, query, max_results: 8, search_depth: 'basic' }),
  });
  if (!res.ok) throw new Error('Tavily search failed');
  const data = (await res.json()) as { results?: Array<{ url?: string }> };
  return (data.results ?? []).map(r => r.url ?? '').filter(Boolean);
}

async function searchWithSerper(query: string, apiKey: string): Promise<string[]> {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    signal: AbortSignal.timeout(12000),
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
    body: JSON.stringify({ q: query, num: 8, gl: 'us', hl: 'en' }),
  });
  if (!res.ok) throw new Error('Serper search failed');
  const data = (await res.json()) as { organic?: Array<{ link?: string }> };
  return (data.organic ?? []).map(r => r.link ?? '').filter(Boolean);
}

async function searchWithBrave(query: string, apiKey: string): Promise<string[]> {
  const url = 'https://api.search.brave.com/res/v1/web/search?' + new URLSearchParams({ q: query, count: '8' });
  const res = await fetch(url, {
    signal: AbortSignal.timeout(12000),
    headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey },
  });
  if (!res.ok) throw new Error('Brave search failed');
  const data = (await res.json()) as { web?: { results?: Array<{ url?: string }> } };
  return (data.web?.results ?? []).map(r => r.url ?? '').filter(Boolean);
}

async function searchWithMcpHook(query: string, endpoint: string): Promise<string[]> {
  const token = process.env.PROSPECT_SEARCH_MCP_TOKEN?.trim();
  const res = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(12000),
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify({ query, limit: 8 }),
  });
  if (!res.ok) throw new Error('MCP search failed');
  const data = (await res.json()) as { urls?: string[]; results?: Array<{ url?: string; link?: string }> };
  const fromUrls = Array.isArray(data.urls) ? data.urls : [];
  const fromResults = Array.isArray(data.results) ? data.results.map(r => r.url ?? r.link ?? '') : [];
  return [...fromUrls, ...fromResults].filter(Boolean).slice(0, 8);
}

async function searchWithDuckDuckGo(query: string, io: Transport): Promise<string[]> {
  const searchUrl = 'https://html.duckduckgo.com/html/?' + new URLSearchParams({ q: query });
  const result = await readPublicPage(searchUrl, io, { timeoutMs: 10000 });
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const m of result.body.matchAll(/<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*>/gi)) {
    const hrefMatch = /href="([^"]+)"/i.exec(m[0]);
    if (!hrefMatch) continue;
    const target = decodeDdgLink(hrefMatch[1]);
    if (!target || seen.has(target) || isLowSignalDirectoryUrl(target)) continue;
    try {
      publicWebUrl(target);
      seen.add(target);
      urls.push(target);
      if (urls.length >= 8) break;
    } catch {
      // Skip social/maps/unsafe results safely.
    }
  }
  return urls;
}

async function searchWithBingRss(input: ProspectQuery, io: Transport): Promise<{ urls: string[]; mapsHits?: ProspectCandidate[] }> {
  const params = io === transport
    ? new URLSearchParams({ format: 'rss', ensearch: '1', setlang: 'en-US', q: input.query })
    : new URLSearchParams({ format: 'rss', q: input.query });
  const search = 'https://www.bing.com/search?' + params;
  const result = await readPublicPage(search, io);
  if (!/<rss\b/i.test(result.body)) throw new Error('Bing RSS unavailable');
  const items = result.body.split(/<item>/i).slice(1, 9);
  if (input.sourceMode === 'google_maps') {
    const mapsHits = items.flatMap((item): ProspectCandidate[] => {
      const url = item.match(/<link>([^<]+)<\/link>/i)?.[1].replaceAll('&amp;', '&') ?? '';
      if (!officialMapsUrl(url)) return [];
      const companyName = cleanPublicText(item.match(/<title>([^<]+)<\/title>/i)?.[1] ?? '').replace(/\s*[-–] Google Maps$/i, '');
      const excerpt = cleanPublicText(item.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? '');
      return companyName && excerpt
        ? [{ url, sourceUrl: url, companyName, excerpt, lineRef: '公开搜索摘要', enrichmentStatus: 'partial' }]
        : [];
    });
    return { urls: [], mapsHits };
  }
  const urls = items
    .map(item => item.match(/<link>([^<]+)<\/link>/i)?.[1].replaceAll('&amp;', '&') ?? '')
    .filter(u => u && (io !== transport || !isLowSignalDirectoryUrl(u)));
  return { urls };
}

function mergeContacts(base: ExtractedHtmlContacts, next: ExtractedHtmlContacts): ExtractedHtmlContacts {
  const socialLinks: ProspectSocialLinks = {
    linkedin: base.socialLinks.linkedin || next.socialLinks.linkedin,
    facebook: base.socialLinks.facebook || next.socialLinks.facebook,
    instagram: base.socialLinks.instagram || next.socialLinks.instagram,
    twitter: base.socialLinks.twitter || next.socialLinks.twitter,
  };
  return {
    emails: [...new Set([...base.emails, ...next.emails])].slice(0, 8),
    phones: [...new Set([...base.phones, ...next.phones])].slice(0, 6),
    whatsapps: [...new Set([...base.whatsapps, ...next.whatsapps])].slice(0, 4),
    contactPerson: base.contactPerson || next.contactPerson,
    socialLinks,
    country: base.country || next.country,
    contactPageUrls: [...new Set([...base.contactPageUrls, ...next.contactPageUrls])].slice(0, 6),
  };
}

function cleanSocialLinks(links: ProspectSocialLinks): ProspectSocialLinks | undefined {
  const out: ProspectSocialLinks = {};
  if (links.linkedin) out.linkedin = links.linkedin;
  if (links.facebook) out.facebook = links.facebook;
  if (links.instagram) out.instagram = links.instagram;
  if (links.twitter) out.twitter = links.twitter;
  return Object.keys(out).length ? out : undefined;
}

function buildProbeUrls(pageUrl: string, discovered: string[]): string[] {
  const parsed = URL.parse(pageUrl);
  if (!parsed) return [];
  const origin = parsed.origin;
  const selfNorm = parsed.origin + parsed.pathname.replace(/\/+$/, '');
  const defaults = ['/contact', '/contact-us', '/about', '/about-us'].map(p => origin + p);
  const out: string[] = [];
  const seen = new Set<string>([selfNorm]);
  for (const candidate of [...discovered, ...defaults]) {
    const u = URL.parse(candidate);
    if (!u || u.origin !== origin) continue;
    const norm = u.origin + u.pathname.replace(/\/+$/, '');
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(u.href);
    if (out.length >= 4) break;
  }
  return out;
}

function buildEnrichedExcerpt(pageText: string, contacts: ExtractedHtmlContacts): string {
  const contactLines: string[] = [];
  if (contacts.emails.length) contactLines.push('Email: ' + contacts.emails.slice(0, 2).join(', '));
  if (contacts.phones.length) contactLines.push('Phone: ' + contacts.phones[0]);
  if (contacts.whatsapps.length) contactLines.push('WhatsApp: ' + contacts.whatsapps[0]);
  if (contacts.contactPerson) contactLines.push('Contact: ' + contacts.contactPerson);
  const suffix = contactLines.length ? ' | ' + contactLines.join(' · ') : '';
  const leadBudget = Math.max(200, 920 - suffix.length);
  const head = pageText.slice(0, leadBudget).trim();
  if (!suffix) return head;
  // Avoid repeating if all primary contacts already appear verbatim in head.
  const headLower = head.toLowerCase();
  const missing = contactLines.filter(line => {
    const val = line.split(': ')[1]?.toLowerCase() ?? '';
    return val && !headLower.includes(val);
  });
  return missing.length ? (head + ' | ' + missing.join(' · ')).slice(0, 980) : head;
}

export async function enrichLeadWebsite(
  raw: string,
  io = transport,
  options?: { probeSubpages?: boolean },
): Promise<ProspectCandidate> {
  const page = await readPublicPage(raw, io);
  const titleMatch = page.body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
  const title = cleanPublicText(titleMatch).slice(0, 160);
  const domain = new URL(page.url).hostname.replace(/^www\./, '');
  let contacts = extractContactsFromHtml(page.body, page.url);
  let lineRef = '官网首页';

  const shouldProbe = options?.probeSubpages !== false &&
    (!contacts.emails.length || (!contacts.phones.length && !contacts.whatsapps.length));
  if (shouldProbe) {
    const probeUrls = buildProbeUrls(page.url, contacts.contactPageUrls);
    // Bounded concurrency of 2, bounded timeout 4s per subpage, full SSRF checks on every hop.
    for (let i = 0; i < probeUrls.length; i += 2) {
      const batch = probeUrls.slice(i, i + 2);
      const settled = await Promise.allSettled(
        batch.map(probeUrl => readPublicPage(probeUrl, io, { timeoutMs: 4000 })),
      );
      let enrichedFromSubpage = false;
      for (const res of settled) {
        if (res.status !== 'fulfilled') continue;
        const subContacts = extractContactsFromHtml(res.value.body, res.value.url);
        const beforeCount = contacts.emails.length + contacts.phones.length + contacts.whatsapps.length;
        contacts = mergeContacts(contacts, subContacts);
        const afterCount = contacts.emails.length + contacts.phones.length + contacts.whatsapps.length;
        if (afterCount > beforeCount) {
          enrichedFromSubpage = true;
          lineRef = '官网与联系页';
        }
      }
      if (enrichedFromSubpage && contacts.emails.length && (contacts.phones.length || contacts.whatsapps.length)) {
        break;
      }
    }
  }

  const email = contacts.emails[0];
  const phone = contacts.phones[0];
  const whatsapp = contacts.whatsapps[0];
  const socialLinks = cleanSocialLinks(contacts.socialLinks);
  const enrichmentStatus: LeadEnrichmentStatus = (email || phone || whatsapp) ? 'enriched' : 'partial';
  const excerpt = buildEnrichedExcerpt(page.text, contacts);

  return {
    companyName: title || domain,
    domain,
    email,
    phone,
    whatsapp,
    contactPerson: contacts.contactPerson,
    socialLinks,
    country: contacts.country,
    sourceUrl: page.url,
    enrichmentStatus,
    url: page.url,
    excerpt,
    lineRef,
    reviewReason: title && page.text ? undefined : '需确认企业名称',
  };
}

export function configuredSearchProviderName(): string {
  if (process.env.TAVILY_API_KEY?.trim()) return 'tavily';
  if (process.env.SERPER_API_KEY?.trim()) return 'serper';
  if (process.env.BRAVE_SEARCH_API_KEY?.trim()) return 'brave';
  if (process.env.PROSPECT_SEARCH_MCP_URL?.trim()) return 'mcp';
  return 'duckduckgo';
}

export async function publicSearchWithMeta(
  input: ProspectQuery,
  io = transport,
): Promise<{ hits: ProspectCandidate[]; searchProvider: string }> {
  let urls = input.urls ?? [];
  let searchProvider = urls.length ? 'direct_url' : 'bing_rss';

  if (!urls.length) {
    const isCustomIo = io !== transport;
    if (!isCustomIo && input.sourceMode !== 'google_maps') {
      const tavilyKey = process.env.TAVILY_API_KEY?.trim();
      const serperKey = process.env.SERPER_API_KEY?.trim();
      const braveKey = process.env.BRAVE_SEARCH_API_KEY?.trim();
      const mcpUrl = process.env.PROSPECT_SEARCH_MCP_URL?.trim();

      if (tavilyKey) {
        try {
          urls = await searchWithTavily(input.query, tavilyKey);
          searchProvider = 'tavily';
        } catch {
          // Fall through to zero-key fallback cleanly.
        }
      } else if (serperKey) {
        try {
          urls = await searchWithSerper(input.query, serperKey);
          searchProvider = 'serper';
        } catch {
          // Fall through to zero-key fallback cleanly.
        }
      } else if (braveKey) {
        try {
          urls = await searchWithBrave(input.query, braveKey);
          searchProvider = 'brave';
        } catch {
          // Fall through to zero-key fallback cleanly.
        }
      } else if (mcpUrl) {
        try {
          urls = await searchWithMcpHook(input.query, mcpUrl);
          searchProvider = 'mcp';
        } catch {
          // Fall through to zero-key fallback cleanly.
        }
      }

      if (!urls.length) {
        try {
          urls = await searchWithDuckDuckGo(input.query, io);
          searchProvider = 'duckduckgo';
        } catch {
          // Fall back to Bing RSS below.
        }
      }
    }

    if (!urls.length) {
      const fallbackUrl = 'https://www.bing.com/search?' + new URLSearchParams({ format: 'rss', q: input.query });
      try {
        const bing = await searchWithBingRss(input, io);
        searchProvider = 'bing_rss';
        if (bing.mapsHits) return { hits: bing.mapsHits, searchProvider };
        urls = bing.urls;
      } catch {
        return {
          hits: [failedHit(fallbackUrl, '公开检索暂不可用，可指定企业网页重试')],
          searchProvider: searchProvider || 'unavailable',
        };
      }
    }
  }

  const hits: ProspectCandidate[] = [];
  for (let i = 0; i < urls.length; i += 3) {
    hits.push(
      ...(await Promise.all(
        urls.slice(i, i + 3).map(async raw => {
          try {
            return await enrichLeadWebsite(raw, io, { probeSubpages: io === transport });
          } catch (error) {
            const reason =
              error instanceof Error && /^(禁止|仅支持|网页|域名)/.test(error.message)
                ? error.message
                : '读取失败，请重试';
            return failedHit(raw, reason);
          }
        }),
      )),
    );
  }
  return { hits, searchProvider };
}

export async function publicSearch(input: ProspectQuery, io = transport): Promise<ProspectCandidate[]> {
  const { hits } = await publicSearchWithMeta(input, io);
  return hits;
}
