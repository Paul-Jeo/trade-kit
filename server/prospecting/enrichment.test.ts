import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pgBin } from '../../tests/runtime.ts';
import { resolveConfiguredModel } from './agent.ts';
import { isolatedPg } from './pg-fixture.ts';
import { enrichLeadWebsite, type Transport } from './public-web.ts';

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
  } finally {
    await app.close();
  }
});
