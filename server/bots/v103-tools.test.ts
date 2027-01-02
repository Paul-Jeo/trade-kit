import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initialWorkspace } from "../../src/domain.ts";
import { create } from "../../src/customers.ts";
import { computeOverviewMetrics } from "../../src/overview-domain.ts";
import { computeSnapshotDashboard } from "../../src/crm-dashboard.ts";
import { VELA_CORE_MAX_TURN_CALLS, VELA_CORE_TOOL_NAMES } from "../../src/bot-tools.ts";
import { newCompany, saveCompany } from "../../src/companies.ts";
import { NEW_BOT_CORE_GRANTS } from "../../src/bot-types.ts";

test("V103 core tools on isolated PostgreSQL", async t => {
  const root = await mkdtemp(join(tmpdir(), "trade-bots-"));
  const bin = process.env.QUOTE_PG_BIN || [
    "/opt/homebrew/opt/postgresql@17/bin", "/usr/local/opt/postgresql@17/bin", "C:/Program Files/PostgreSQL/17/bin",
  ].find(dir => existsSync(join(dir, process.platform === "win32" ? "initdb.exe" : "initdb"))) || "";
  const cluster = join(root, "pg");
  const control = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
  const env = { ...process.env };
  let started = false;
  const socket = createServer();
  t.after(async () => {
    if (started) control("-m", "fast", "-w", "stop");
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "bot_test", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
  control("-l", join(root, "pg.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start");
  started = true;
  Object.assign(process.env, { DATABASE_URL: `postgresql://bot_test@127.0.0.1:${port}/postgres`,
    QUOTE_WORKSPACE_ID: "bot-test", QUOTE_OPEN_ACCESS: "0", QUOTE_CHAT_MEDIA_ROOT: join(root, "media"),
    QUOTE_PUBLIC_ORIGIN: "", QUOTE_CRM_EXTRACTION_DAILY_LIMIT: "200", QUOTE_CRM_DISABLED: "0",
    QUOTE_BOTS_DISABLED: "0", QUOTE_CRM_EXTRACTION_DISABLED: "0" });
  const { createApi } = await import("../api.ts");
  const { store, workspaceId } = await import("../store.ts");
  const { kbSearch } = await import("./core.ts");
  const { getCrmSnapshot } = await import("../crm/queries.ts");
  const db = store.pool;
  const app = await createApi();
  try {
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    type Headers = Record<string, string>;
    async function call(path: string, headers: Headers, body?: unknown, status = 200, method = body ? "POST" : "GET") {
      const res = await fetch(base + "/api" + path, { method, headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
      const data = res.status === 204 ? null : await res.json();
      if (path.startsWith("/bots")) assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.equal(res.status, status, path + " " + JSON.stringify(data));
      if (status === 503) assert.ok(res.headers.get("retry-after"));
      return { data, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
    }
    const password = "bot-test-password";
    const admin = await call("/setup", {}, { name: "admin", password });
    const privileged = { cookie: admin.cookie, origin: base };
    await call("/members", privileged, { name: "user", password, role: "member" });
    const login = await call("/login", {}, { name: "user", password });
    const web = { cookie: login.cookie, origin: base };
    const customer = create({ name:"Old",phone:"123456789",email:"",contact:"",address:"",note:"",registration:"" });
    const company = {...newCompany(),name:"Fixture Trading"};
    const data = saveCompany(initialWorkspace(),company);
    data.customers = [customer];
    await store.save(0,data);
    const companyId = company.id;
    async function setup(page: Headers) {
      const device = (await call("/bots/devices",page,{fingerprintShort:"0123456789ab"})).data;
      const headers = {...page,"X-Bot-Device-Id":device.device.deviceId,"X-Bot-Device-Token":device.deviceToken};
      const bot = (await call("/bots/workspace",page)).data.bots[0];
      assert.deepEqual(bot.coreGrants,NEW_BOT_CORE_GRANTS);
      const open = async (status=200,purpose="chat") => (await call("/bots/core/open",headers,{botId:bot.id,purpose},status)).data;
      const grant = await open();
      const run = async (tool:string,args:object={},status=200,opId:string=randomUUID(),grantToken=grant.grantToken) =>
        (await call("/bots/core/call",headers,{grantToken,tool,args,opId},status)).data;
      return {headers,bot,grant,open,run};
    }
    const {run,grant,bot,open,headers} = await setup(privileged);
    const member = await setup(web);
    const adminId = admin.data.user.id;
    const accounts = [randomUUID(),randomUUID()];
    await t.test("V2 tools, dynamic accounts, pagination, member admin denial and frame guards", async () => {
      assert.equal(grant.capabilitiesVersion,2);
      assert.equal(grant.writeMode,"direct");
      assert.deepEqual(grant.tools.sort(),[...VELA_CORE_TOOL_NAMES].sort());
      assert.equal((await open(200,"manual_automation")).writeMode,"direct");
      assert.equal(member.grant.tools.includes("vela_kb_entry_upsert"),false);
      await member.run("vela_kb_entry_upsert",{companyId,title:"a",body:"b",kind:"rule"},403);
      await member.run("vela_company_upsert",{name:"blocked"},403);
      await run("vela_unknown",{},400);
      await run("vela_settings_update_translation",{apiKey:"forbidden"},400);
      await run("vela_share_create",{orderId:"no",docType:"quotation",confirmed:false},403);
      await run("vela_crm_upsert_customers",{items:Array(100).fill({name:"Test",note:"测".repeat(500)})},413);
      for (const id of accounts) await db.query(`INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status)
        VALUES($1,$2,$3,$4,'active')`,[id,workspaceId,adminId,"account-"+id]);
      const first = (await run("vela_chat_list_accounts",{limit:1})).result;
      assert.ok(first.nextCursor);
      const second = (await run("vela_chat_list_accounts",{limit:1,cursor:first.nextCursor})).result;
      assert.deepEqual([first.data[0].accountId,second.data[0].accountId],accounts.slice().sort());
      assert.deepEqual((await member.run("vela_chat_list_accounts")).result.data,[]);
    });
    await t.test("prospect tools keep records private, deduplicate, respect DNC and stop at a gated draft", async () => {
      const tools = ["summary","save_research","ingest_candidates","add_evidence","save_draft"].map(s => "vela_prospect_"+s);
      assert.deepEqual(grant.tools.filter((s:string) => s.startsWith("vela_prospect_")).sort(),tools.sort());
      const {grantToken} = await open();
      const use = async (name:string,args:object,status=200,opId=randomUUID()) => {
        const reply = await run("vela_prospect_"+name,args,status,opId,grantToken);
        if (status !== 200) return;
        if (name !== "summary") {
          assert.deepEqual(reply.mutatedScopes,["prospecting"]);
          assert.equal(reply.receipt.status,"committed");
        }
        return reply.result.data;
      };
      const source = {url:"https://buyer.test/about",excerpt:"Acme imports pumps, contact kim@buyer.test",lineRef:"L4"};
      const {report} = await use("save_research",{productName:"Pumps",summary:"Regional sales",sources:[source],
        hsCandidates:[{code:"8413",label:"Pumps"},{code:"841370",label:"Centrifugal"}],selectedHsCode:"841370"});
      assert.equal(report.selectedHsCode,"841370");
      const contacts = [{id:"kim",name:"Kim",title:"Buyer",email:"kim@buyer.test",isPrimary:true}];
      const addresses = [{id:"a",kind:"operating",address:"A",mapsVerdict:"unverified"}];
      const item = {...source,companyName:"Acme",contacts,addresses,summary:"Industrial buyer"};
      await db.query("INSERT INTO prospect_dnc_registry(workspace_id,identity_key) VALUES($1,'email:stop@other.test')",[workspaceId]);
      const ingest = {query:"pumps",reportId:report.id,candidates:[item,item,
        {...source,companyName:"DNC",contacts:[{...contacts[0],email:"stop@other.test"}]},
        {...source,companyName:"Broken",url:"file:///not-public"}]};
      await member.run("vela_prospect_ingest_candidates",ingest,404);
      const opId = randomUUID();
      const {batch,counts,leads} = await use("ingest_candidates",ingest,200,opId);
      assert.equal((await use("ingest_candidates",ingest,200,opId)).batch.id,batch.id);
      assert.deepEqual(counts,{new_company:1,duplicate:1,excluded:1,error:1,unchanged:0,known_new_evidence:0,pending_review:0});
      assert.equal(leads.length,1);
      const leadId = leads[0].id;
      const repeated = await use("ingest_candidates",{query:"pumps",candidates:[item,{...source,companyName:"---"}]});
      assert.equal(repeated.counts.unchanged,1);
      assert.equal(repeated.counts.pending_review,1);
      const more = await use("ingest_candidates",{query:"pumps",candidates:[{...item,lineRef:"L8"}]});
      assert.equal(more.counts.known_new_evidence,1);
      assert.equal(more.leads[0].id,leadId);
      await use("ingest_candidates",{query:"pumps",candidates:[{...source,companyName:"Oversize",contacts:Array(11).fill(contacts[0])}]},400);
      const evidence = {...source,dimensionKey:"direct_import_signal",sourceKind:"maps",verdict:"supports",
        url:"https://maps.google.com/?q=Acme"};
      await member.run("vela_prospect_add_evidence",{leadId,evidences:[evidence]},404);
      const {dossier} = await use("add_evidence",{leadId,evidences:[evidence],leadPatch:{verificationHold:true}});
      assert.equal(dossier.dimensions.direct_import_signal,"pending");
      assert.equal(dossier.contactTitle,"Buyer");
      assert.equal(dossier.summary,item.summary);
      assert.deepEqual(dossier.addresses,addresses);
      assert.deepEqual(dossier.contacts,contacts);
      const evidences = ["company_identity","product_fit","direct_import_signal","contact_channel"].map(dimensionKey =>
        ({...source,dimensionKey,sourceKind:"trade_record",verdict:"supports"}));
      await use("add_evidence",{leadId,evidences});
      const message = {leadId,senderCompanyId:companyId,currentCompanyId:companyId,recipientName:"Kim",
        editedSubject:"Pumps",editedBody:"What specifications do you need?",createOnly:true};
      await member.run("vela_prospect_save_draft",message,404);
      const {draft,gates} = await use("save_draft",message);
      assert.equal(draft.status,"internal_draft");
      assert.equal(gates.length,8);
      assert.deepEqual(gates.filter((g:{status:string}) => g.status==="blocked").map((g:{code:string}) => g.code),["dossier_not_eligible"]);
      await use("save_draft",message,409);
      await use("send",{leadId},400);
      const config = join(root,"prospect-mail.json");
      await writeFile(config,JSON.stringify([{memberId:adminId,workspaceId,senderEmail:"sales@seller.test",
        mailChannel:"gmail",companyId,accessToken:"test-only-private-token"}]));
      process.env.VELA_PROSPECT_MAIL_CONFIG = config;
      const summary = await use("summary",{batchId:batch.id,limit:1});
      assert.equal(summary.leads[0].id,leadId);
      assert.equal(summary.analytics.draftCount,1);
      assert.equal(summary.analytics.sentCount,0);
      assert.deepEqual(summary.mailbox,{senderEmail:"sales@seller.test",companyId,mailChannel:"gmail"});
      assert.ok(!JSON.stringify(summary).includes("test-only-private-token"));
      assert.equal(summary.batches[0].id,batch.id);
      const other = (await member.run("vela_prospect_summary")).result.data;
      assert.equal(other.analytics.totalLeads,0);
      assert.equal(other.mailbox,null);
      delete process.env.VELA_PROSPECT_MAIL_CONFIG;
      await run("vela_prospect_summary",{},403,randomUUID(),member.grant.grantToken);
      await call("/bots/core/close",headers,{grantToken});
    });
    const tagId = (await run("vela_crm_list_tags")).result.data[0].id;
    const items = Array.from({length:100},(_,i) => ({name:"Buyer "+i,phone:"+86 123456"+String(i).padStart(4,"0"),
      email:"Buyer"+i+"@test.invalid",tier:"A",stage:"S2",tagIds:[tagId],note:"x".repeat(200)}));
    const batch = "vela_crm_upsert_customers";
    let customerId = "";
    await t.test("atomic 100-row dry run, duplicate, stale, forced late failure and op replay", async () => {
      const dry = await run(batch,{items,dryRun:true});
      assert.equal(dry.receipt.status,"preview");
      assert.equal(dry.result.data.created,100);
      assert.equal((await store.state()).revision,1);
      const duplicate = [items[0],{name:"Other",phone:items[0].phone.replace("+","00")}];
      assert.equal((await run(batch,{items:duplicate,dryRun:true})).result.data.ambiguous,2);
      await run(batch,{items:duplicate},409);
      const broken = items.map((v,i)=> i===77 ? {...v,tagIds:["missing"]} : v);
      assert.equal((await run(batch,{items:broken,dryRun:true})).result.data.rows[77].action,"rejected");
      await run(batch,{items:broken},400);
      const opId = randomUUID();
      await db.query("ALTER TABLE crm_opportunities ADD CONSTRAINT fail_row_78 CHECK (title <> 'Buyer 77')");
      try { await run(batch,{items},503,opId); }
      finally { await db.query("ALTER TABLE crm_opportunities DROP CONSTRAINT fail_row_78"); }
      assert.equal((await db.query("SELECT * FROM bot_tool_receipts WHERE op_id=$1",[opId])).rowCount,0);
      assert.equal((await db.query("SELECT * FROM crm_profiles")).rowCount,0);
      assert.equal((await store.state()).revision,1);
      const result = await run(batch,{items},200,opId);
      assert.equal(result.receipt.created,100);
      assert.equal(result.workspaceRevision,2);
      customerId = result.receipt.ids[0];
      const replay = await run(batch,{items},200,opId);
      assert.deepEqual(replay.receipt,result.receipt);
      assert.equal(replay.deduplicated,true);
      await run(batch,{items:items.slice(1)},409,opId);
      assert.equal((await run(batch,{items})).receipt.unchanged,100);
      assert.equal((await store.state()).revision,2);
      for (const table of ["crm_profiles","crm_opportunities","crm_tag_links"])
        assert.equal((await db.query("SELECT * FROM "+table)).rowCount,100);
      await run(batch,{items:[{customerId:customer.id,stage:"S2",owner:"Alice"}]});
      assert.equal((await db.query("SELECT * FROM crm_opportunities WHERE customer_id=$1",[customer.id])).rowCount,1);
      await run(batch,{items:[{email:items[0].email.toLowerCase(),phone:items[1].phone}]},409);
      await run("vela_crm_update_customer",{customerId,expectedProfileVersion:55,owner:"Bob"},409);
    });
    await t.test("non-chat event records no evidence and dashboard matches shared computations", async () => {
      await run("vela_crm_record_event",{customerId,kind:"followup",visibility:"workspace_shared",summary:"Meeting"});
      assert.deepEqual((await db.query("SELECT evidence_refs FROM crm_events WHERE summary='Meeting'")).rows[0].evidence_refs,[]);
      await run("vela_crm_record_event",{customerId,kind:"chat_summary",summary:"No evidence"},400);
      const asOf = "2026-04-11";
      const summary = (await run("vela_overview_get",{companyId,asOf})).result.data;
      const state = await store.state();
      assert.deepEqual(summary.metrics,JSON.parse(JSON.stringify(computeOverviewMetrics(state.data!,companyId,new Date(),asOf))));
      const snapshot = await getCrmSnapshot(admin.data.user);
      assert.deepEqual(summary.crm,computeSnapshotDashboard(snapshot));
      assert.equal(summary.pendingReviewCount,(await call("/bots/me",privileged)).data.pendingReviewCount);
      assert.equal(summary.pendingDecisions,0);
    });
    await t.test("KB rules and pricing are internal, outbound search stays filtered", async () => {
      await run("vela_kb_entry_upsert",{companyId,title:"加价率",body:"核心成本 markup",kind:"fact"});
      const found = await run("vela_kb_search",{companyId,kind:"fact",q:"markup"});
      assert.equal(found.result.data.length,1);
      assert.deepEqual(await store.transaction(c => kbSearch(c,companyId,"fact","markup",3)),[]);
      await run("vela_kb_quote_rows_upsert",{companyId,rows:[{productName:"Widget",costCny:"123"}]});
      const price = (await run("vela_kb_search",{companyId,kind:"price",q:"Widget"})).result.data[0];
      assert.equal(price.costPrice,123);
      assert.ok(price.pricingConfig.defaultMarkupRate);
      await run("vela_kb_company_config_update",{companyId,expectedKbRevision:0,markupPct:"2"},409);
    });
    await t.test("self edits advance this grant once per committed change", async () => {
      const arg = {expectedDocRevision:1,body:"memory"};
      const op = randomUUID();
      const first = await run("vela_bot_update_memory",arg,200,op);
      assert.equal(first.versions.profileVersion,bot.profileVersion+1);
      assert.equal((await run("vela_bot_update_memory",arg,200,op)).deduplicated,true);
      await run("vela_bot_update_soul",{expectedDocRevision:1,body:"stale"},409);
      const result = await run("vela_bot_update_soul",{expectedDocRevision:2,body:"soul"});
      assert.equal(result.versions.profileVersion,bot.profileVersion+2);
      assert.equal((await run("vela_bot_get_self")).result.data.soul,"soul");
    });
    await t.test("order PATCH survives partial workspace updates", async () => {
      const created = await run("vela_order_create",{companyId,customerId,items:[{name:"Widget",quantity:"2",price:"10"}]});
      const orderId = created.result.data.orderId;
      await run("vela_order_update",{orderId,expectedRevision:1,customer:"New name"});
      await run("vela_products_upsert",{items:[{name:"Widget",price:"2.5"}]});
      await run("vela_glossary_upsert",{items:[{lang:"en",source:"配件",targetText:"parts"}]});
      await run("vela_glossary_upsert",{items:[{scope:"company",target:companyId,lang:"en",source:"配件",targetText:"accessories"}]});
      const scoped = await run("vela_glossary_list",{scope:"company",target:companyId});
      assert.equal(scoped.result.data[0].text,"accessories");
      assert.equal((await store.state()).data.glossary[0].text,"parts");
      await run("vela_crm_update_customer",{customerId,contact:"Bob"});
      assert.equal((await store.state()).data?.quotes[0].customer,"New name");
      assert.equal((await run("vela_order_get",{orderId})).result.data.quote.revision,2);
      await run("vela_order_update",{orderId,expectedRevision:1,customer:"stale"},409);
    });
    await t.test("Bug 8 automatic pool, in-flight reuse, cached translations and Retry-After",async t => {
      let upstreamCalls = 0;
      const upstream = createServer((req,res) => {
        req.resume();
        upstreamCalls++;
        res.end(JSON.stringify({choices:[{message:{content:"已翻译"}}]}));
      });
      await new Promise<void>(resolve => upstream.listen(0,"127.0.0.1",resolve));
      t.after(() => new Promise<void>(resolve => upstream.close(() => resolve())));
      const address = upstream.address();
      assert.ok(address && typeof address !== "string");
      Object.assign(process.env,{QUOTE_TRANSLATION_API_CONFIG:join(root,"missing-config.json"),
        QUOTE_TRANSLATION_API_KEY:"local-test",QUOTE_TRANSLATION_BASE_URL:"http://127.0.0.1:"+address.port+"/v1",
        QUOTE_CHAT_OPENAI_PROXY_URL:""});
      const {sync} = await import("../chat/store.ts");
      const accountId = accounts[0];
      await sync(admin.data.user,{waAccountId:accountId,messages:Array.from({length:123},(_,i) => ({
        dir:"in" as const,peerJid:"buyer@wa",sentAt:new Date().toISOString(),externalMsgId:"m-"+i,bodyText:"message "+(i===122?0:i)
      }))});
      const rows = (await db.query("SELECT id,thread_id FROM chat_messages WHERE wa_account_id=$1 ORDER BY substring(external_msg_id from 3)::int",[accountId])).rows;
      const incoming = (i:number) => ({mode:"message",messageId:rows[i].id,trigger:"auto"});
      const translate = (body:object) => call("/chat/translate",privileged,body);
      await Promise.all([translate(incoming(0)),translate(incoming(0))]);
      assert.equal(upstreamCalls,1);
      for (let i=1;i<120;i++) await translate(incoming(i));
      assert.equal(upstreamCalls,120);
      const limited = await fetch(base+"/api/chat/translate",{method:"POST",headers:{...privileged,"content-type":"application/json"},
        body:JSON.stringify(incoming(120))});
      assert.equal(limited.status,429);
      assert.ok(Number(limited.headers.get("Retry-After"))>0);
      assert.equal((await translate(incoming(0))).data.cached,true);
      assert.equal((await translate(incoming(122))).data.cached,true);
      assert.equal((await translate({...incoming(120),trigger:"manual"})).data.cached,false);
      assert.equal((await translate({...incoming(121),force:true})).data.cached,false);
      assert.equal(upstreamCalls,122);
      const threadId = rows[0].thread_id;
      await run("vela_chat_bind_customer",{accountId,threadId,customerId});
      const messages = (await run("vela_chat_get_messages",{accountId,threadId,limit:1})).result.data;
      await run("vela_crm_record_event",{customerId,kind:"chat_summary",summary:"Request",evidence:[messages[0].ref]});
      await run("vela_chat_mark_handled",{accountId,threadId});
      assert.equal((await db.query("SELECT needs_reply FROM chat_threads WHERE id=$1",[threadId])).rows[0].needs_reply,false);
    });
    await t.test("company, template, preference and KB mutations are durable and versioned", async () => {
      const {ids} = (await run("vela_company_upsert",{name:"Second seller"})).receipt;
      const co = ids[0];
      const updated = await run("vela_template_create",{companyId:co,name:"Copy"});
      const templateId = updated.receipt.ids[0];
      const rev = updated.versions.template;
      await run("vela_template_update",{templateId,name:"New Copy",expectedRevision:rev});
      await run("vela_template_publish",{templateId,setDefault:true,expectedRevision:rev+1});
      assert.equal((await run("vela_company_get",{companyId:co})).result.data.defaultTemplateId,templateId);
      await run("vela_settings_update_translation",{defaultTargetLang:"en",autoTranslateInbound:true});
      const state = await store.state();
      await store.save(state.revision,state.data);
      assert.equal((await run("vela_settings_get")).result.data.translation.defaultTargetLang,"en");
      const content = JSON.stringify([{title:"Import",kind:"rule",body:"Internal"}]);
      const preview = await run("vela_kb_import_preview",{companyId:co,content});
      assert.equal(preview.receipt.status,"preview");
      await run("vela_kb_import_apply",{companyId:co,content,expectedKbRevision:0});
      await run("vela_kb_assets_upsert",{companyId:co,items:[{title:"Brochure",filename:"brochure.pdf",sendPolicy:"review"}]});
      const stateKb = (await run("vela_kb_workspace",{companyId:co})).result.data;
      assert.equal(stateKb.entries.length,1);
      assert.equal(stateKb.assets[0].sendPolicy,"forbidden");
      await run("vela_kb_entry_delete",{companyId:co,entryId:stateKb.entries[0].id});
      await run("vela_company_disable",{companyId:co,disabled:true});
      await run("vela_kb_workspace",{companyId:co},403);
    });
    await t.test("direct CRM tool calls check out a single client and share one receipt",async () => {
      const { core } = await import("./core.ts");
      const { hash } = await import("../store.ts");
      const owner = {user:admin.data.user,owner:adminId,device:headers["X-Bot-Device-Id"],
        proof:hash(headers["X-Bot-Device-Token"]),session:hash(admin.cookie.split("=")[1]),generation:0,lease:""};
      const input = {grantToken:grant.grantToken,tool:"vela_crm_manage_opportunity",opId:randomUUID(),
        args:{action:"create",title:"Additional",customerId}};
      let connections = 0;
      const count = () => { connections++; };
      db.on("acquire",count);
      try { await core(owner,"call",input); }
      finally { db.off("acquire",count); }
      assert.equal(connections,1);
      assert.equal((await db.query("SELECT * FROM bot_tool_receipts WHERE op_id=$1",[input.opId])).rowCount,1);
      assert.equal((await db.query("SELECT * FROM crm_opportunities WHERE customer_id=$1",[customerId])).rowCount,2);
    });
    await t.test("sharing requires confirmation and expires, preview does not remove the order",async () => {
      const {grantToken} = await open();
      const tool = (name:string,args:object,status=200,opId:string=randomUUID()) => run(name,args,status,opId,grantToken);
      const order = (await tool("vela_order_create",{companyId,customerId,items:[{name:"Sample",unit:"pc",price:"12",quantity:"2"}]})).result.data;
      const params = {orderId:order.orderId,docType:"quotation",confirmed:true,expiresInDays:1};
      const opId = randomUUID();
      await tool("vela_share_create",{...params,language:"vi"},409);
      assert.equal((await db.query("SELECT * FROM public_shares WHERE quote_id=$1",[order.orderId])).rowCount,0);
      const shared = (await tool("vela_share_create",params,200,opId)).result.data;
      assert.equal((await tool("vela_share_create",params,200,opId)).result.data.path,shared.path);
      assert.equal((await fetch(base+"/api"+shared.path)).status,200);
      await db.query("UPDATE public_shares SET payload=payload||jsonb_build_object('expiresAt',now()-interval '1 minute') WHERE quote_id=$1",[order.orderId]);
      assert.equal((await fetch(base+"/api"+shared.path)).status,404);
      const remove = {orderId:order.orderId,expectedRevision:1};
      assert.equal((await tool("vela_order_delete",{...remove,dryRun:true})).receipt.status,"preview");
      await tool("vela_order_get",{orderId:order.orderId});
      await tool("vela_order_delete",remove);
      await tool("vela_order_get",{orderId:order.orderId},403);
      await call("/bots/core/close",headers,{grantToken});
    });
    await t.test("old grants, mutual exclusion, Web grant expansion, stale scope",async () => {
      const save = (coreGrants:object,status:number,page:Headers=headers,expectedScopeVersion=1) =>
        call("/bots/profiles/"+bot.id+"/grants",page,{coreGrants,expectedScopeVersion},status,"PATCH");
      await save({...bot.coreGrants,accountIds:[accounts[0]]},400);
      await save({...bot.coreGrants,companyIds:[companyId]},400);
      await db.query("UPDATE bot_profiles SET core_grants='{}' WHERE id=$1",[bot.id]);
      const upgraded = await open();
      assert.equal(upgraded.writeMode,"direct");
      assert.ok(upgraded.tools.includes("vela_order_create"));
      assert.equal(upgraded.effectiveScopeSummary.modules.prospecting,true);
      await call("/bots/core/close",headers,{grantToken:upgraded.grantToken});
      await db.query(`UPDATE bot_profiles SET core_grants='{"enabled":false}' WHERE id=$1`,[bot.id]);
      await open(403);
      const legacy = {enabled:true,modules:{orders:true,kb:true,crm:true,products:true,chat:true},
        accountIds:[],companyIds:[companyId],allowProposals:true,allowAllCustomers:true};
      await save(legacy,200);
      await save(bot.coreGrants,409);
      const old = await open();
      assert.equal(old.writeMode,"propose");
      assert.ok(!old.tools.some((name:string) => name.startsWith("vela_prospect_")));
      await run("vela_prospect_summary",{},403,randomUUID(),old.grantToken);
      assert.ok(old.tools.includes("vela_glossary_search"));
      for (const name of ["vela_overview_get","vela_companies_list","vela_templates_list","vela_settings_get","vela_order_create"])
        assert.ok(!old.tools.includes(name));
      await run("vela_order_create",{companyId},403,randomUUID(),old.grantToken);
      await save(bot.coreGrants,200,privileged,2);
      await run("vela_chat_list_accounts",{},403,randomUUID(),old.grantToken);
    });
    await t.test("proactive replies are scoped, receipted manual drafts in both inbox views", async () => {
      const tool = "vela_reply_propose", threadId = randomUUID(), other = randomUUID();
      const draft = {text:"Would a smaller shipment help?",language:"en",zhReference:"小批量发货是否更合适？"};
      const scoped = {...bot.coreGrants,writeMode:"propose",allowAllCompanies:false,companyIds:[companyId],
        allowAllAccounts:false,accountIds:[accounts[0]],allowAllCustomers:false};
      const save = (coreGrants:object,expectedScopeVersion:number) => call("/bots/profiles/"+bot.id+"/grants",headers,
        {coreGrants,expectedScopeVersion},200,"PATCH");
      const stale = await open();
      const outside = (await run("vela_company_upsert",{name:"Other seller"},200,randomUUID(),stale.grantToken)).receipt.ids[0];
      await run(tool,{...draft,customerId,companyId:outside},403,randomUUID(),stale.grantToken);
      await save(scoped,3);
      const {grantToken} = await open();
      const propose = (args:object,status=200,opId:string=randomUUID()) => run(tool,{...draft,...args},status,opId,grantToken);
      await db.query(`INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,customer_id,last_direction,last_message_at)
        VALUES($1,$2,$3,'buyer-a',$4,'out',now()-interval '3 days'),($5,$2,$6,'buyer-b',$4,'out',now()-interval '5 days')`,
        [threadId,workspaceId,accounts[0],customer.id,other,accounts[1]]);
      await db.query(`UPDATE wa_accounts SET takeover_mode='auto_guarded',takeover_bot_id=$2,
        takeover_policy='{"deliveryChannel":"browser_native","silentActivation":{"enabled":true}}' WHERE id=$1`,[accounts[0],bot.id]);
      await run(tool,{...draft,threadId},403,randomUUID(),stale.grantToken);
      await propose({},400);
      await propose({threadId,zhReference:" "},400);
      await propose({threadId,reminderId:randomUUID()},400);
      await propose({threadId,customerId},403);
      await propose({threadId:other},403);
      await propose({threadId,companyId:outside},403);
      await propose({accountId:accounts[1],customerId:customer.id},403);
      await member.run(tool,{...draft,threadId},403);
      await db.query("UPDATE crm_profiles SET do_not_contact=true WHERE customer_id=$1",[customer.id]);
      await propose({threadId},403);
      await db.query("UPDATE crm_profiles SET do_not_contact=false WHERE customer_id=$1",[customer.id]);
      assert.equal((await db.query("SELECT FROM bot_silent_outbox")).rowCount,0);

      const target = {customerId:customer.id,companyId}, op = randomUUID();
      const first = await propose(target,200,op);
      assert.equal(first.receipt.status,"proposed");
      assert.equal(first.result.data.threadId,threadId);
      const replay = await propose(target,200,op);
      assert.equal(replay.deduplicated,true);
      assert.deepEqual(replay.result,first.result);
      await propose({...target,text:"Changed"},409,op);
      await propose({threadId},409);
      const another = randomUUID();
      await db.query(`INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,customer_id,last_direction,last_message_at)
        VALUES($1,$2,$3,'buyer-c',$4,'out',now()-interval '1 day')`,[another,workspaceId,accounts[0],customer.id]);
      await propose(target,409);
      await propose({threadId:another},409);
      const inbox = async (query:string) => (await call("/bots/inbox?"+query,privileged)).data.items;
      const items = await inbox("silentThreadId="+threadId);
      assert.equal(items.length,1);
      const [item] = items;
      assert.equal(item.sourceKind,"silent_outbox");
      assert.equal(item.sourceId,first.result.data.draftId);
      assert.equal(item.subKind,"needs_review");
      assert.equal(item.meta.proactive,true);
      assert.equal(item.meta.draftText,draft.text);
      assert.equal(item.meta.zhReference,draft.zhReference);
      assert.equal(item.meta.autoSendEligible,false);
      assert.equal(item.meta.autoSendStatus,null);
      assert.ok((await inbox("botId="+bot.id)).some((v:{key:string}) => v.key===item.key));
      assert.equal((await db.query("SELECT FROM bot_silent_outbox")).rowCount,1);
      assert.deepEqual((await call("/bots/takeover/due-sends",headers)).data,[]);
      await call("/bots/takeover/reserve-send/"+item.sourceId,headers,
        {sourceKind:item.sourceKind,expectedDraftVersion:1,expectedActivityEpoch:0},409);
      await call("/bots/inbox/mark",privileged,
        {sourceKind:item.sourceKind,sourceKey:item.key,sourceVersion:item.sourceVersion,resolution:"rejected"});
      assert.deepEqual(await inbox("silentThreadId="+threadId),[]);
      await propose(target,409);
      await propose({threadId});
      await db.query("UPDATE chat_threads SET source_rev=source_rev+1 WHERE id=$1",[threadId]);
      assert.deepEqual(await inbox("silentThreadId="+threadId),[]);
      await save({...scoped,companyIds:[]},4);
      await run(tool,{...draft,threadId},403,randomUUID(),(await open()).grantToken);
      await save({...scoped,allowProposals:false},5);
      await run(tool,{...draft,threadId},403,randomUUID(),(await open()).grantToken);
    });
    await t.test("a proactive reply cannot bypass the per-turn call limit", async () => {
      const {grantToken} = await member.open();
      for (let i=0;i<VELA_CORE_MAX_TURN_CALLS;i++)
        await member.run("vela_chat_list_accounts",{},200,randomUUID(),grantToken);
      await member.run("vela_reply_propose",{customerId,text:"Hello",language:"en",zhReference:"你好"},429,randomUUID(),grantToken);
    });
  } finally {
    await app.close();
  }
});
