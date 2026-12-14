import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {currentRenderer, python, render} from '../tests/freeze/helpers.ts';
import {sealPdfCases, sealPdfInput, sealOrder, sealLocalization} from './seal-pdf.fixture.ts';
import {phase6} from '../src/features.ts';
import {strategyOf, type Localization} from '../src/localization.ts';
import type {DocType, Quote} from '../src/domain.ts';
import {imageId} from './images.ts';
import {store, hash, quoteHash} from './store.ts';

const fixture = (name: string) => readFileSync(new URL(`../specs/008-electronic-seal/fixtures/${name}`, import.meta.url));
const sealA = 'data:image/png;base64,' + fixture('transparent.png').toString('base64');
const sealB = 'data:image/png;base64,' + fixture('gray.png').toString('base64');
const hashA = imageId(sealA), hashB = imageId(sealB);

// Extract drawn image boxes and horizontal rules in PDF coordinates. The mask
// is a separate XObject on the image, not a second drawing operation.
const inspect = `
import json,sys
from pypdf import PdfReader
from pypdf.generic import ContentStream

def page_geometry(pdf, page):
    stack, images, lines = [], [], []
    sx,sy,x,y = 1,1,0,0
    point = None
    resources = page['/Resources'].get('/XObject', {})
    for a, op in ContentStream(page.get_contents(),pdf).operations:
        if op == b'q': stack.append((sx,sy,x,y))
        elif op == b'Q': sx,sy,x,y = stack.pop()
        elif op == b'cm':
            x,y = x+sx*float(a[4]),y+sy*float(a[5])
            sx,sy = sx*float(a[0]),sy*float(a[3])
        elif op == b'Do':
            image = resources[a[0]].get_object()
            if image['/Subtype'] == '/Image':
                images.append(dict(x=x,y=y,w=sx,h=sy,alpha='/SMask' in image))
        elif op in (b'm', b'l'):
            nx,ny = x+sx*float(a[0]),y+sy*float(a[1])
            if op == b'l' and point and abs(point[1]-ny)<.01:
                lines.append([point[0],nx,ny])
            point = nx,ny
    return dict(width=float(page.mediabox.width),height=float(page.mediabox.height),images=images,lines=lines)

out = {}
for path in sys.argv[1:]:
    pdf = PdfReader(path)
    out[path] = [page_geometry(pdf,p) for p in pdf.pages]
print(json.dumps(out))
`;
type Page = {width:number; height:number; images:{x:number;y:number;w:number;h:number;alpha:boolean}[]; lines:[number,number,number][]};
const readGeometry = (paths: string[]): Record<string, Page[]> =>
  JSON.parse(execFileSync(python, ['-c', inspect, ...paths], {encoding:'utf8', maxBuffer:8_000_000}));
const last = (pages: Page[]) => pages.at(-1)!;
const near = (actual:number, expected:number) => Math.abs(actual - expected) < 0.02;

test('each supported PDF keeps its page count and draws only the seller seal above its own footer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-geometry-'));
  const previousScale = process.env.QUOTE_PREVIEW_SCALE;
  process.env.QUOTE_PREVIEW_SCALE = '0.25';
  const cases = [
    ...sealPdfCases.map(c => ({...c, remarks:0})),
    {layout:'formal',view:'proforma',language:'zh',key:'formal-22-remarks',remarks:22},
    {layout:'modern',view:'proforma',language:'zh',key:'modern-27-remarks',remarks:27},
  ] as const;
  const paths = cases.map(c => ({
    ...c, plain:join(dir,c.key+'-plain','quote.pdf'), stamped:join(dir,c.key+'-stamped','quote.pdf'),
  }));
  try {
    for (const c of cases) {
      const input = sealPdfInput(c, c.remarks);
      render(currentRenderer, input, dir, c.key+'-plain');
      render(currentRenderer, {...input, seal:sealA}, dir, c.key+'-stamped');
    }
    const pages = readGeometry(paths.flatMap(({plain,stamped}) => [plain,stamped]));
    for (const c of paths) {
      const plain = pages[c.plain], stamped = pages[c.stamped];
      assert.equal(stamped.length, plain.length, c.key);
      if (c.remarks) assert.equal(stamped.length, 1, c.key);
      const images = stamped.flatMap(p => p.images);
      assert.equal(plain.flatMap(p => p.images).length, 0, c.key);
      if (c.view === 'quotation') {
        assert.ok(readFileSync(c.stamped).equals(readFileSync(c.plain)), c.key);
        assert.equal(images.length, 0, c.key);
        continue;
      }
      assert.equal(images.length, 1, c.key);
      const page = last(stamped), image = page.images[0];
      assert.ok(image?.alpha, c.key);
      assert.ok(near(image.w, 38*72/25.4) && near(image.h, image.w), c.key);
      assert.deepEqual(stamped.map(p => p.lines), plain.map(p => p.lines), c.key);
      const footer = c.layout === 'formal' ? 32 : 37;
      const line = page.lines.find(([x0,x1,y]) => near(y, footer) && x1-x0 > page.width*.8)!;
      assert.ok(line, `${c.key}: footer rule`);
      const [left,right] = line;
      const frame = right - left;
      const seller = c.view === 'contract' ? [left, left + frame/2]
        : c.layout === 'formal' || c.layout === 'modern' ? [left + frame/2, right]
          : [left + frame*.30, left + frame*.78];
      assert.ok(image.x >= seller[0] - .02 && image.x + image.w <= seller[1] + .02, c.key);
      assert.ok(image.y >= footer + 3.98 && image.y + image.h <= page.height - 28, c.key);
      if (c.remarks) assert.ok(near(image.y, footer + 4), `${c.key}: lifted to clear the footer`);
      if (c.view !== 'contract' || c.layout === 'formal') {
        // The classic rule continues through the date column to the right.
        const cx = image.x + image.w / 2;
        const cy = image.y + image.h / 2;
        const signature = page.lines.find(([x0,x1,y]) => x0 >= seller[0]-.02 && x0 <= cx && x1 >= cx &&
          (c.layout === 'formal' || c.layout === 'modern' ? near((x0 + x1) / 2,cx) : near(x0,seller[0])) &&
          (c.remarks ? y < cy && cy-y < 12 : near(y,cy)));
        assert.ok(signature, `${c.key}: aligned with the seller signature rule`);
      }
    }
  } finally {
    if (previousScale === undefined) delete process.env.QUOTE_PREVIEW_SCALE;
    else process.env.QUOTE_PREVIEW_SCALE = previousScale;
    rmSync(dir, {recursive:true,force:true});
  }
});

test('a narrow seller column reduces the seal to leave three points on each side', () => {
  const script = `
import json,runpy,sys
renderer = runpy.run_path(sys.argv[1])
seal = renderer['seller_seal'](sys.argv[2],76,38)
print(json.dumps([seal.size, seal.dx, seal.wrap(76,100)]))
`;
  const output = execFileSync(python,['-c',script,currentRenderer,sealA],{encoding:'utf8'});
  assert.deepEqual(JSON.parse(output),[70,38,[0,0]]);
});

type Job = {
  id: string; quote: Quote | {order: Quote; sealHash: string}; cache_key: string; renderer_hash: string;
  view: DocType; localization?: Localization; status: string; attempts: number; cycle_attempts: number;
  result?: any;
};

test('PDF endpoints and worker use one seal snapshot per job without invalidating the saved order or translation', async t => {
  const {q,data} = sealOrder();
  data.quotes = [q];
  for (const company of data.companies!) delete company.seal;
  const seller = data.companies!.find(c => c.id === q.companyId)!;
  const localization = sealLocalization(q,'fr');
  const jobs = new Map<string,Job>(), assets = new Map<string,Buffer>(), revisions = new Map<number,string>();
  const exports = new Map<string,any>();
  const assetReads: string[] = [];
  let workspace = structuredClone(data), workspaceRevision = 0;
  const row = (value?: unknown) => ({rowCount: value === undefined ? 0 : 1, rows: value === undefined ? [] : [value]});
  async function query(sql: string, args: any[] = []): Promise<any> {
    if (sql.startsWith("SELECT data->'companies'")) return row({companies:workspace.companies});
    if (sql.startsWith('SELECT revision,data FROM workspace_state')) return row({data:workspace,revision:workspaceRevision});
    if (sql.includes('FROM template_versions')) {
      const found = data.templates.find(t=>t.id===args[1] && t.version===args[2]);
      if (!found) return row();
      const {status:_status,...template} = found;
      return row({data:found,content_hash:hash(template)});
    }
    if (sql.startsWith('INSERT INTO workspace_state') || sql.startsWith('INSERT INTO template_versions') ||
      sql.startsWith('INSERT INTO quote_heads') || sql.startsWith('DELETE FROM quote_heads')) return row();
    if (sql.startsWith('UPDATE workspace_state')) { workspaceRevision=args[1];workspace=structuredClone(args[2]);return row(); }
    if (sql.startsWith('INSERT INTO quote_revisions')) {
      if (!revisions.has(args[2])) revisions.set(args[2],args[3]);
      return row();
    }
    if (sql.startsWith('SELECT content_hash FROM quote_revisions')) return row({content_hash:revisions.get(args[2])});
    if (sql.startsWith('SELECT r.data FROM quote_heads')) return row({data:workspace.quotes.find(q=>q.id===args[1])});
    if (sql.startsWith('SELECT * FROM localizations')) return row({...localization,quote:q,quote_id:q.id,strategy:strategyOf('fr')});
    if (sql.startsWith('INSERT INTO assets')) { if (!assets.has(args[1])) assets.set(args[1],args[3]);return row(); }
    if (sql.startsWith('SELECT hash,mime,bytes FROM assets')) {
      const [id] = args[1];assetReads.push(id);
      return assets.has(id) ? row({hash:id,mime:'image/png',bytes:assets.get(id)}) : row();
    }
    if (sql.startsWith('SELECT manifest FROM pdf_exports')) {
      const manifest = sql.includes('AND id=$2') ? [...exports.values()].find(e=>e.id===args[1]) : exports.get(args[1]);
      return manifest ? row({manifest}) : row();
    }
    if (sql.startsWith('INSERT INTO pdf_exports')) {
      if (exports.has(args[1])) return row();
      exports.set(args[1],args[5]);return row({id:args[2]});
    }
    if (sql.startsWith('INSERT INTO pdf_files')) return row();
    if (sql.startsWith('INSERT INTO pdf_jobs')) {
      const [id,,key,,,quote,renderer_hash,loc,view] = args;
      if (![...jobs.values()].some(j=>j.cache_key===key))
        jobs.set(id,{id,cache_key:key,quote:structuredClone(quote),renderer_hash,localization:loc,view,status:'queued',attempts:0,cycle_attempts:0});
      return row();
    }
    if (sql.startsWith('SELECT id,status,attempts')) return row([...jobs.values()].find(j=>j.cache_key===args[1]));
    if (sql.startsWith('SELECT id AS "jobId"')) return row({...jobs.get(args[1]),jobId:args[1]});
    if (sql.startsWith('SELECT id FROM pdf_jobs')) return row(jobs.get(args[0]));
    if (sql.startsWith("UPDATE pdf_jobs SET status='succeeded'")) {
      Object.assign(jobs.get(args[0])!,{status:'succeeded',result:args[1]});return row();
    }
    if (sql.startsWith('SELECT quote,renderer_hash,localization,view') || sql.startsWith('SELECT status,result')) return row(jobs.get(args[0]));
    if (sql.startsWith('SELECT * FROM pdf_jobs')) return row([...jobs.values()].find(j=>j.status==='queued'));
    if (sql.startsWith("UPDATE pdf_jobs SET status='running'")) {
      const j=jobs.get(args[0])!;j.status='running';j.attempts++;j.cycle_attempts++;return row();
    }
    if (sql.startsWith("UPDATE pdf_jobs SET status='failed'")) {
      if (!sql.includes('RETURNING id')) jobs.get(args[0])!.status='failed';
      return row();
    }
    if (sql.startsWith("UPDATE pdf_jobs SET status='queued'")) { jobs.get(args[0])!.status='queued';return row(); }
    if (sql.startsWith('INSERT INTO pdf_job_events')) return row();
    throw new Error(sql);
  }
  t.mock.method(store,'migrate',async()=>{});
  t.mock.method(store.pool,'query',query);
  t.mock.method(store,'transaction',async (run:Function)=>run({query}));
  const dir = mkdtempSync(join(tmpdir(), 'seal-api-'));
  const previousRoot = process.env.QUOTE_PDF_ROOT, previousAccess = process.env.QUOTE_OPEN_ACCESS;
  process.env.QUOTE_PDF_ROOT=dir;process.env.QUOTE_OPEN_ACCESS='1';
  const {createApi} = await import('./api.ts');
  const {claim,failJob} = await import('./jobs.ts');
  const {cacheKey,render:renderJob} = await import('./render-service.ts');
  const app=await createApi();
  t.after(async()=>{
    await app.close();
    rmSync(dir,{recursive:true,force:true});
    if (previousRoot === undefined) delete process.env.QUOTE_PDF_ROOT; else process.env.QUOTE_PDF_ROOT=previousRoot;
    if (previousAccess === undefined) delete process.env.QUOTE_OPEN_ACCESS; else process.env.QUOTE_OPEN_ACCESS=previousAccess;
  });
  const put = () => app.inject({method:'PUT',url:'/api/state',payload:{baseRevision:workspaceRevision,data}});
  const save = async () => {
    const response = await put();assert.equal(response.statusCode,200,response.body);
  };
  const post = (sealHash:string, view:DocType='proforma', quote=q, translated=true) => app.inject({method:'POST',url:'/api/pdf',
    payload:{quote,view,sealHash,...(translated ? {language:'fr',localizationId:localization.id,localizationVersion:localization.version} : {})}});
  async function queue(sealHash:string,view?:DocType,quote?:Quote,translated?:boolean) {
    const response=await post(sealHash,view,quote,translated);
    assert.equal(response.statusCode,202,response.body);return response.json().jobId as string;
  }
  const retry = (id:string,sealHash:string) => app.inject({method:'POST',url:`/api/jobs/${id}/retry`,payload:{sealHash}});
  async function finish(id:string,sealHash:string,expectedImageCount:number) {
    const j=await claim();assert.equal(j?.id,id);assert.equal(j?.sealHash,sealHash);
    assert.equal(j.cache_key,cacheKey(j.quote,j.renderer_hash,j.localization,j.view,sealHash));
    assert.equal(quoteHash(j.quote),revisions.get(j.quote.revision));
    const pdf=await renderJob(j.quote,j.cache_key,j.renderer_hash,{id,token:j.token},new AbortController().signal,j.localization,j.view,sealHash);
    assert.equal(pdf.sealHash,sealHash);
    const path=join(dir,pdf.id,'quote.pdf');
    assert.equal(readGeometry([path])[path].flatMap(p=>p.images).length,expectedImageCount,id);
    const download=await app.inject({method:'GET',url:pdf.downloadUrl});
    assert.equal(download.statusCode,200);
    assert.ok(download.rawPayload.equals(readFileSync(path)));
    return pdf;
  }
  const stale = async (response:PromiseLike<{statusCode:number;json():any}>) => {
    const result=await response;assert.equal(result.statusCode,409);
    assert.equal(result.json().error,'印章刚改过，请刷新页面后再下载');
  };

  await save(); // The old draft has no seal field on any company.
  const plain=await finish(await queue(''),'',0);
  seller.seal='data:image/jpeg;base64,'+fixture('white.jpg').toString('base64');
  assert.equal((await put()).statusCode,400);
  seller.seal=sealA;await save();
  const jobA=await queue(hashA);
  assert.equal(await queue(hashA),jobA);
  const failedA=await queue(hashA,'commercial');
  await stale(post('')); // An older tab cannot get its cached, previously unstamped PDF.
  seller.seal=sealB;await save();
  const outputA=await finish(jobA,hashA,1); // Accepted while A was current, rendered after B was saved.
  const failure=await claim();assert.equal(failure?.id,failedA);
  await failJob(failedA,failure.token,'Test renderer failure');
  await stale(retry(failedA,hashA));
  await stale(retry(failedA,hashB)); // A new tab also cannot reuse a job that names A.
  await stale(post(hashA));
  const outputB=await finish(await queue(hashB),hashB,1);
  assert.notEqual(outputA.sha256,outputB.sha256);
  assert.equal(outputA.localizationId,localization.id);assert.equal(outputB.localizationVersion,localization.version);
  assert.deepEqual(assetReads,[hashA,hashB]);
  assert.equal(assets.size,2);
  const cachedB=await post(hashB);assert.equal(cachedB.statusCode,200);assert.equal(cachedB.json().id,outputB.id);
  const failedB=await queue(hashB,'commercial');
  const failureB=await claim();assert.equal(failureB?.id,failedB);
  await failJob(failedB,failureB.token,'Test retry');
  const retryB=await retry(failedB,hashB);assert.equal(retryB.statusCode,202,retryB.body);
  assert.equal(retryB.json().jobId,failedB);
  assert.deepEqual(assetReads,[hashA,hashB], 'retry checks the hash without reading the image');
  await finish(failedB,hashB,1);
  seller.seal='';await save();
  const deleted=await post('');assert.equal(deleted.statusCode,200);assert.equal(deleted.json().id,plain.id);
  assert.equal(revisions.size,1);

  seller.seal=sealB;await save();
  const unstamped=structuredClone(q);unstamped.revision++;unstamped.doc!.stamp=false;
  data.quotes=[unstamped];await save();
  assert.equal(workspace.quotes[0].doc!.stamp,false);
  const invalid=structuredClone(unstamped);Object.assign(invalid.doc!,{stamp:'false'});
  assert.equal((await post('', 'proforma', invalid, false)).statusCode,400);
  await finish(await queue('', 'proforma', unstamped, false),'',0);
  await stale(post(hashB,'proforma',unstamped,false));

  t.mock.property(phase6,'enabled',false);
  await finish(await queue('', 'proforma', q, false),'',0);
  assert.deepEqual(assetReads,[hashA,hashB,hashB], 'switch-off and unchecked orders never read a seal');
});
