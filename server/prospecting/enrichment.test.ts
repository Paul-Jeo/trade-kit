import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pgBin } from '../../tests/runtime.ts';
import { resolveConfiguredModel } from './agent.ts';
import { isolatedPg } from './pg-fixture.ts';
import {
  enrichLeadWebsite,
  isCnBingRedirect,
  isDdgChallengeResponse,
  isNoiseProspectDomain,
  publicSearchWithMeta,
  type Transport,
} from './public-web.ts';

test('enrichLeadWebsite extracts mailto/tel/wa.me from /contact subpage and blocks SSRF redirects', async () => {
  const visited: string[] = [];
  const io: Transport = {
    resolve: async () => ['93.184.216.34'],
    read: async (url) => {
      visited.push(url.href);
      if (url.pathname === '/' || url.pathname === '') {
        return {
          body: `<html><head><title>Mekong Solar Importers</title></head><body>
            <h1>Mekong Solar Importers</h1>
            <p>Commercial LED & solar wholesaler in Ho Chi Minh City.</p>
            <a href="/contact-us">Contact Us</a>
            <a href="/about">About</a>
            <a href="https://www.linkedin.com/company/mekong-solar">LinkedIn</a>
          </body></html>`,
        };
      }
      if (url.pathname === '/contact-us') {
        return {
          body: `<html><body>
            <h2>Get in touch</h2>
            <a href="mailto:procurement@mekongsolar.vn">Email Procurement</a>
            <a href="tel:+84 28 3999 8888">Call</a>
            <a href="https://wa.me/84909888777">WhatsApp</a>
            <p>Contact Person: Tran Minh</p>
          </body></html>`,
        };
      }
      if (url.pathname === '/about') {
        // Attempt SSRF redirect to AWS metadata IP — must be blocked safely without failing lead enrichment.
        return { body: '', location: 'http://169.254.169.254/latest/meta-data/' };
      }
      throw new Error('404');
    },
  };

  const result = await enrichLeadWebsite('https://mekongsolar.vn/', io);
  assert.equal(result.companyName, 'Mekong Solar Importers');
  assert.equal(result.domain, 'mekongsolar.vn');
  assert.equal(result.email, 'procurement@mekongsolar.vn');
  assert.equal(result.phone, '+842839998888');
  assert.equal(result.whatsapp, '+84909888777');
  assert.equal(result.contactPerson, 'Tran Minh');
  assert.equal(result.country, 'Vietnam');
  assert.equal(result.socialLinks?.linkedin, 'https://www.linkedin.com/company/mekong-solar');
  assert.equal(result.enrichmentStatus, 'enriched');
  assert.equal(result.lineRef, '官网与联系页');
  assert.match(result.excerpt, /procurement@mekongsolar\.vn/);
  assert.ok(visited.includes('https://mekongsolar.vn/contact-us'));
  assert.ok(!visited.some(u => u.includes('169.254.169.254')));
});

test('resolveConfiguredModel reuses configured AI provider account when PROSPECT_LLM_* is unset', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vela-prospect-llm-'));
  const received: string[] = [];
  const srv = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    received.push(req.url + '|' + req.headers.authorization);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ ok: true }) } }] }));
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const addr = srv.address();
  assert.ok(addr && typeof addr !== 'string');
  const prevEnv = {
    PROSPECT_LLM_BASE_URL: process.env.PROSPECT_LLM_BASE_URL,
    PROSPECT_LLM_MODEL: process.env.PROSPECT_LLM_MODEL,
    PROSPECT_LLM_API_KEY: process.env.PROSPECT_LLM_API_KEY,
    PROSPECT_LLM_DISABLE_AUTO: process.env.PROSPECT_LLM_DISABLE_AUTO,
    VELA_LOCAL_CLI_PROVIDERS_FILE: process.env.VELA_LOCAL_CLI_PROVIDERS_FILE,
  };
  try {
    delete process.env.PROSPECT_LLM_BASE_URL;
    delete process.env.PROSPECT_LLM_MODEL;
    delete process.env.PROSPECT_LLM_API_KEY;
    delete process.env.PROSPECT_LLM_DISABLE_AUTO;
    const file = join(dir, 'providers.json');
    writeFileSync(file, JSON.stringify({
      providers: {
        deepseek: {
          activeAccountId: 'acc-1',
          accounts: [{ id: 'acc-1', kind: 'api_key', apiKey: 'sk-user-key', baseUrl: `http://127.0.0.1:${addr.port}/v1`, model: 'deepseek-chat' }],
        },
      },
    }));
    process.env.VELA_LOCAL_CLI_PROVIDERS_FILE = file;
    const model = await resolveConfiguredModel();
    assert.ok(model, 'should resolve user configured provider account');
    const out = await model('prospect_research', 'Return ok', { x: 1 });
    assert.deepEqual(out, { ok: true });
    assert.deepEqual(received, ['/v1/chat/completions|Bearer sk-user-key']);
  } finally {
    srv.close();
    rmSync(dir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('PATCH /leads/:id and POST /leads/:id/enrich persist contact details, notes, ignore flag, and evidence on PG17', async t => {
  await isolatedPg(t, pgBin);
  const { createApi } = await import('../api.ts');
  const { store, workspaceId } = await import('../store.ts');
  const { prospectingApi, createProspectingApi } = await import('./api.ts');
  const db = store.pool;
  let mode: 'initial' | 'enrich' = 'initial';
  const plugin = createProspectingApi({
    publicWeb: async () => mode === 'initial'
      ? [{
        companyName: 'Danang Industrial Co.',
        domain: 'danangindustrial.vn',
        url: 'https://danangindustrial.vn/',
        sourceUrl: 'https://danangindustrial.vn/',
        excerpt: 'Danang Industrial Co. distributor in Vietnam',
        lineRef: '官网首页',
        enrichmentStatus: 'partial',
      }]
      : [{
        companyName: 'Danang Industrial Co.',
        domain: 'danangindustrial.vn',
        email: 'sales@danangindustrial.vn',
        phone: '+842363888999',
        whatsapp: '+84905111222',
        contactPerson: 'Le Tuan',
        country: 'Vietnam',
        socialLinks: { linkedin: 'https://www.linkedin.com/company/danang-industrial' },
        url: 'https://danangindustrial.vn/contact',
        sourceUrl: 'https://danangindustrial.vn/',
        excerpt: 'Danang Industrial Co. | Email: sales@danangindustrial.vn · Phone: +842363888999',
        lineRef: '官网与联系页',
        enrichmentStatus: 'enriched',
      }],
  });
  t.mock.method(prospectingApi, 'middleware', plugin.middleware);
  const app = await createApi();
  try {
    await store.migrate();
    await db.query('INSERT INTO workspace_state(workspace_id,data) VALUES($1,$2)', [workspaceId, { customers: [], companies: [] }]);
    const base = await app.listen({ host: '127.0.0.1', port: 0 });
    const headers = { 'content-type': 'application/json', 'x-prospecting-view': 'internal' };
    const setupRes = await fetch(base + '/api/setup', {
      method: 'POST', headers, body: JSON.stringify({ name: 'owner', password: 'offline-123456' }),
    });
    const cookie = setupRes.headers.get('set-cookie')?.split(';')[0] ?? '';

    const batchRes = await fetch(base + '/api/prospecting/batches', {
      method: 'POST', headers: { ...headers, cookie },
      body: JSON.stringify({ query: 'industrial vietnam', sourceMode: 'public_web' }),
    });
    assert.equal(batchRes.status, 201);
    const batch = await batchRes.json();
    const leadId = batch.hits[0].leadId;
    assert.ok(leadId);

    // Enrich lead from website
    mode = 'enrich';
    const enrichRes = await fetch(base + `/api/prospecting/leads/${leadId}/enrich`, {
      method: 'POST', headers: { ...headers, cookie }, body: '{}',
    });
    assert.equal(enrichRes.status, 200);
    const enriched = await enrichRes.json();
    assert.equal(enriched.email, 'sales@danangindustrial.vn');
    assert.equal(enriched.phone, '+842363888999');
    assert.equal(enriched.whatsapp, '+84905111222');
    assert.equal(enriched.contactPerson, 'Le Tuan');
    assert.equal(enriched.enrichmentStatus, 'enriched');
    assert.equal(enriched.dimensions.contact_channel, 'verified');

    // Update notes & ignored state via PATCH
    const patchRes = await fetch(base + `/api/prospecting/leads/${leadId}`, {
      method: 'PATCH', headers: { ...headers, cookie },
      body: JSON.stringify({ notes: '已报价 500 套', ignored: true }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.notes, '已报价 500 套');
    assert.equal(patched.ignored, true);

    const listRes = await fetch(base + '/api/prospecting/leads', { headers: { ...headers, cookie } });
    const leads = await listRes.json();
    assert.equal(leads[0].phone, '+842363888999');
    assert.equal(leads[0].whatsapp, '+84905111222');
    assert.equal(leads[0].ignored, true);
    assert.equal(leads[0].notes, '已报价 500 套');
    const patch = async (body: object, status = 200) => {
      const res = await fetch(base + '/api/prospecting/leads/' + leadId, {
        method: 'PATCH', headers: { ...headers, cookie }, body: JSON.stringify(body),
      });
      assert.equal(res.status, status, JSON.stringify(body));
      return res.json();
    };
    const addr = {id:'a',kind:'operating',address:'Road 1',mapsVerdict:'mismatch',mapsUrl:'https://maps.google.com/?q=One'};
    const addresses = [addr,{...addr,id:'b',kind:'registered',mapsVerdict:'unverified',mapsUrl:''}];
    const primary = {id:'p',name:'Kim',title:'Buyer',email:'kim@new.test',phone:'123',whatsapp:'456',isPrimary:true};
    const contacts = [{id:'other',name:'Li'},primary];
    const updated = await patch({addresses,contacts,verificationHold:true});
    assert.deepEqual(updated.addresses,addresses);
    assert.deepEqual(updated.contacts,contacts);
    assert.equal(updated.verificationHold,true);
    assert.match(updated.outreachEligibility.reason,/地址/);
    assert.deepEqual([updated.contactPerson,updated.contactTitle,updated.email,updated.phone,updated.whatsapp],
      ['Kim','Buyer','kim@new.test','123','456']);
    const saved = (await db.query('SELECT identity_keys,outreach_ineligible_reason FROM prospect_leads WHERE id=$1',[leadId])).rows[0];
    assert.ok(saved.identity_keys.includes('email:kim@new.test'));
    assert.equal(saved.outreach_ineligible_reason,updated.outreachEligibility.reason);
    const revised = await patch({contactTitle:'Director',email:'direct@new.test',verificationHold:false});
    assert.deepEqual(revised.contacts[1],{...primary,title:'Director',email:'direct@new.test'});
    for (const invalid of [{verificationHold:'true'},{contactTitle:'\u0001'},{contactTitle:'\ud800'},{contactTitle:'a'.repeat(161)},
      {addresses:null},{addresses:Array(11).fill(addr)},{addresses:[{...addr,mapsUrl:'https://bad.test'}]},
      {addresses:[{...addr,address:'a'.repeat(401)}]},{addresses:[{...addr,mapsNote:'a'.repeat(1001)}]},
      {contacts:[{...primary,email:'invalid'}]},{contacts:Array(11).fill(primary)},{contacts:[primary,{...primary,id:'z'}]}])
      await patch(invalid,400);
    const reread = (await (await fetch(base+'/api/prospecting/leads',{headers:{...headers,cookie}})).json())[0];
    assert.deepEqual(reread.contacts,revised.contacts);
    assert.equal(reread.verificationHold,false);


    // Verify searchDegraded + degraded fallbackReason persist cleanly to prospect_batches and return over HTTP.
    const { writeBatch, getBatch } = await import('./store.ts');
    const sessionRes = await fetch(base + '/api/session', { headers: { cookie } });
    const session = await sessionRes.json();
    const memberId = session.user.id;
    const degradedBatchId = '22222222-2222-4222-8222-222222222222';
    const savedDegraded = await writeBatch(
      memberId,
      {
        id: degradedBatchId,
        query: 'led distributor vietnam',
        sourceMode: 'public_web',
        effectiveSource: 'public_web',
        fallbackReason: '免费海外公开搜索当前受限，请配置海外搜索服务密钥或直接粘贴官网链接。',
        searchProvider: 'degraded',
        searchDegraded: true,
        mapsUrl: null,
        counts: { new_company: 0, known_new_evidence: 0, unchanged: 0, duplicate: 0, excluded: 0, pending_review: 0, error: 0 },
        rawHitCount: 0,
        createdAt: new Date().toISOString(),
      },
      { kind: 'add', items: [] },
    );
    assert.equal(savedDegraded.searchDegraded, true);
    assert.equal(savedDegraded.searchProvider, 'degraded');
    assert.equal(savedDegraded.rawHitCount, 0);
    const reloadedDegraded = await getBatch(memberId, degradedBatchId);
    assert.equal(reloadedDegraded.searchDegraded, true);
    assert.match(reloadedDegraded.fallbackReason ?? '', /免费海外公开搜索当前受限/);
    const httpBatchRes = await fetch(base + `/api/prospecting/batches/${degradedBatchId}`, {
      headers: { ...headers, cookie },
    });
    assert.equal(httpBatchRes.status, 200);
    const httpBatch = await httpBatchRes.json();
    assert.equal(httpBatch.searchDegraded, true);
    assert.equal(httpBatch.searchProvider, 'degraded');
    assert.match(httpBatch.fallbackReason ?? '', /免费海外公开搜索当前受限/);
  } finally {
    await app.close();
  }
});

test('zero-key prospecting detects DDG 202 challenge, cn.bing.com redirect poisoning, and noise domains cleanly', async () => {
  assert.equal(isDdgChallengeResponse('', 202), true);
  assert.equal(isDdgChallengeResponse('', 429), true);
  assert.equal(isDdgChallengeResponse('<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too</div>', 200), true);
  assert.equal(isDdgChallengeResponse('<a class="result__a" href="https://mekongsolar.vn">Mekong</a>', 200), false);

  assert.equal(isCnBingRedirect('https://cn.bing.com/search?format=rss&q=led'), true);
  assert.equal(
    isCnBingRedirect('https://www.bing.com/search?format=rss', '<rss><channel><link>https://cn.bing.com/search?q=led</link><item></item></channel></rss>'),
    true,
  );
  assert.equal(
    isCnBingRedirect('https://www.bing.com/search?format=rss', '<rss><channel><link>https://www.bing.com/search?q=led</link><item></item></channel></rss>'),
    false,
  );

  for (const noise of [
    'https://www.etsy.com/shop/some-seller',
    'https://www.britannica.com/technology/LED',
    'https://www.merriam-webster.com/dictionary/wholesaler',
    'https://www.zhihu.com/question/12345',
    'https://en.wikipedia.org/wiki/Distributor',
    'https://www.baidu.com/s?wd=led',
    'https://www.amazon.com/dp/B001',
    'https://www.youtube.com/watch?v=abc',
  ]) {
    assert.equal(isNoiseProspectDomain(noise), true, noise);
  }
  for (const valid of [
    'https://mekongsolar.vn/contact',
    'https://www.nordiclighting.de/',
    'https://danangindustrial.com',
  ]) {
    assert.equal(isNoiseProspectDomain(valid), false, valid);
  }

  // Scenario 1: DDG returns HTTP 202 anti-bot challenge + Bing redirects to cn.bing.com with garbage pages.
  const visited1: string[] = [];
  const io1: Transport = {
    resolve: async () => ['93.184.216.34'],
    read: async (url) => {
      visited1.push(url.href);
      if (url.hostname === 'html.duckduckgo.com') {
        return { body: '<html><body>challenge</body></html>', statusCode: 202 };
      }
      if (url.hostname === 'www.bing.com') {
        return { body: '', location: 'https://cn.bing.com/search?format=rss&q=led' };
      }
      if (url.hostname === 'cn.bing.com') {
        return {
          body: '<rss><channel><link>https://cn.bing.com/search?q=led</link>'
            + '<item><link>https://www.etsy.com/about</link></item>'
            + '<item><link>https://www.britannica.com/science/light</link></item>'
            + '<item><link>https://www.zhihu.com/question/999</link></item></channel></rss>',
        };
      }
      throw new Error('should never fetch poisoned pages: ' + url.href);
    },
  };
  const degraded1 = await publicSearchWithMeta({ query: 'led floodlight distributor vietnam', sourceMode: 'public_web' }, io1);
  assert.equal(degraded1.hits.length, 0);
  assert.equal(degraded1.searchDegraded, true);
  assert.equal(degraded1.searchProvider, 'degraded');
  assert.match(degraded1.degradedReason ?? '', /Tavily|Serper|Brave|MCP/);
  assert.match(degraded1.degradedReason ?? '', /官网链接/);
  assert.ok(!visited1.some(u => u.includes('etsy.com') || u.includes('britannica.com') || u.includes('zhihu.com')));

  // Scenario 2: DDG challenge HTML + Bing returns only noise domains -> 0 imported + degraded notice.
  const io2: Transport = {
    resolve: async () => ['93.184.216.34'],
    read: async (url) => {
      if (url.hostname === 'html.duckduckgo.com') {
        return { body: '<div class="anomaly-modal">Please complete the following challenge</div>' };
      }
      if (url.hostname === 'www.bing.com') {
        return {
          body: '<rss><channel><link>https://www.bing.com/search?q=led</link>'
            + '<item><link>https://www.etsy.com/shop/a</link></item>'
            + '<item><link>https://www.merriam-webster.com/dictionary/led</link></item>'
            + '<item><link>https://www.amazon.com/s?k=led</link></item></channel></rss>',
        };
      }
      throw new Error('should not enrich filtered noise domains: ' + url.href);
    },
  };
  const degraded2 = await publicSearchWithMeta({ query: 'led distributor', sourceMode: 'public_web' }, io2);
  assert.equal(degraded2.hits.length, 0);
  assert.equal(degraded2.searchDegraded, true);
  assert.ok(degraded2.degradedReason);

  // Scenario 3: DDG mixes noise domains with a real B2B distributor -> only real B2B site is enriched.
  const io3: Transport = {
    resolve: async () => ['93.184.216.34'],
    read: async (url) => {
      if (url.hostname === 'html.duckduckgo.com') {
        return {
          body: `<html><body>
            <a class="result__a" href="https://www.etsy.com/about">Etsy</a>
            <a class="result__a" href="https://www.youtube.com/watch?v=123">Video</a>
            <a class="result__a" href="https://saigonlighting.vn/">Saigon Lighting</a>
          </body></html>`,
        };
      }
      if (url.hostname === 'saigonlighting.vn') {
        return {
          body: '<html><head><title>Saigon Lighting Co.</title></head><body>LED distributor Vietnam sales@saigonlighting.vn</body></html>',
        };
      }
      throw new Error('unexpected url: ' + url.href);
    },
  };
  const okRes = await publicSearchWithMeta({ query: 'led distributor vietnam', sourceMode: 'public_web' }, io3);
  assert.equal(okRes.searchDegraded, false);
  assert.equal(okRes.degradedReason, null);
  assert.equal(okRes.searchProvider, 'duckduckgo');
  assert.equal(okRes.hits.length, 1);
  assert.equal(okRes.hits[0].domain, 'saigonlighting.vn');
  assert.equal(okRes.hits[0].email, 'sales@saigonlighting.vn');
});
