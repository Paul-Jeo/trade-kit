import { lookup } from 'node:dns/promises';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { isIP } from 'node:net';
import { cleanPublicText, contactEmails, officialMapsUrl, publicAddress, publicWebUrl } from '../../src/prospect-rules.ts';
import type { ProspectCandidate, ProspectQuery } from '../../src/prospect-types.ts';

interface Page { body: string; location?: string }
interface Transport {
  resolve: (host: string) => Promise<string[]>;
  read: (url: URL, address: string, signal: AbortSignal) => Promise<Page>;
}

const transport: Transport = {
  resolve: async host => (await lookup(host, {all: true})).map(item => item.address),
  read: (url, address, signal) => new Promise((resolve, reject) => {
    const get = url.protocol === 'https:' ? httpsGet : httpGet;
    // Keep the original Host and TLS name, but never resolve again or reuse a pooled socket.
    get(url, { agent: false, family: isIP(address), signal,
      lookup: (_host, _options, callback) => callback(null, address, isIP(address)),
      headers: { Accept: 'text/html, text/plain, application/rss+xml, application/xml' },
    }, res => {
      const status = res.statusCode ?? 0;
      if ([301,302,303,307,308].includes(status) && res.headers.location) {
        resolve({body: '', location: res.headers.location});
        res.destroy();
        return;
      }
      if (status !== 200 || !/^(text\/(html|plain|xml)|application\/(rss\+xml|xml))(;|$)/i.test(res.headers['content-type'] ?? '')) {
        reject(new Error('网页不可用'));
        res.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('error', reject);
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 512 * 1024) res.destroy(new Error('网页过大'));
        else chunks.push(chunk);
      });
      res.on('end', () => resolve({body: Buffer.concat(chunks).toString('utf8')}));
    }).on('error', reject);
  }),
};

export async function readPublicPage(raw: string, io = transport) {
  let url = publicWebUrl(raw);
  const signal = AbortSignal.timeout(8000);
  for (let hop = 0; hop <= 3; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(host) ? [host] : await io.resolve(host);
    if (!addresses.length || !addresses.every(publicAddress)) throw new Error('域名解析到受限地址');
    signal.throwIfAborted();
    const page = await io.read(url, addresses[0], signal);
    if (!page.location) return { url: url.href, text: cleanPublicText(page.body), body: page.body };
    url = publicWebUrl(page.location, url);
  }
  throw new Error('网页跳转过多');
}

export function failedHit(url: string, reason: string): ProspectCandidate {
  return { companyName: '', url, excerpt: '', lineRef: '', error: reason };
}

export async function publicSearch(input: ProspectQuery, io = transport): Promise<ProspectCandidate[]> {
  let urls = input.urls ?? [];
  if (!urls.length) {
    const search = 'https://www.bing.com/search?' + new URLSearchParams({format: 'rss', q: input.query});
    try {
      const result = await readPublicPage(search, io);
      if (!/<rss\b/i.test(result.body)) throw new Error();
      const items = result.body.split(/<item>/i).slice(1,9);
      // Only consume public search snippets. Never follow a Maps result, even via redirect.
      if (input.sourceMode === 'google_maps') return items.flatMap((item): ProspectCandidate[] => {
        const url = item.match(/<link>([^<]+)<\/link>/i)?.[1].replaceAll('&amp;', '&') ?? '';
        if (!officialMapsUrl(url)) return [];
        const companyName = cleanPublicText(item.match(/<title>([^<]+)<\/title>/i)?.[1] ?? '').replace(/\s*[-–] Google Maps$/i,'');
        const excerpt = cleanPublicText(item.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? '');
        return companyName && excerpt ? [{url,companyName,excerpt,lineRef:'公开搜索摘要'}] : [];
      });
      urls = items.map(item =>
        item.match(/<link>([^<]+)<\/link>/i)?.[1].replaceAll('&amp;', '&') ?? '');
    } catch {
      return [failedHit(search, '公开检索暂不可用，可指定企业网页重试')];
    }
  }
  const hits: ProspectCandidate[] = [];
  for (let i = 0; i < urls.length; i += 3) {
    hits.push(...await Promise.all(urls.slice(i, i + 3).map(async raw => {
      try {
        const page = await readPublicPage(raw, io);
        const title = cleanPublicText(page.body.match(/<title\b[^>]*>([^<]+)<\/title>/i)?.[1] ?? '').slice(0, 160);
        const domain = new URL(page.url).hostname;
        const email = contactEmails(page.text)[0];
        return {companyName: title || domain, domain, email, url: page.url, excerpt: page.text.slice(0, 800),
          lineRef: '正文开头', reviewReason: title && page.text ? undefined : '需确认企业名称'};
      } catch (error) {
        const reason = error instanceof Error && /^(禁止|仅支持|网页|域名)/.test(error.message) ? error.message : '读取失败，请重试';
        return failedHit(raw, reason);
      }
    })));
  }
  return hits;
}
