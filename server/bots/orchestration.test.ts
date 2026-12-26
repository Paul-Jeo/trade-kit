import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initialWorkspace } from "../../src/domain.ts";
import { create } from "../../src/customers.ts";
import { createOrder } from "../../src/documents.ts";
import { newCompany, saveCompany } from "../../src/companies.ts";

test("Orchestration and quick actions on isolated PostgreSQL", async t => {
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
    const order = createOrder(data.templates[0],data,company.id);
    order.schemes[0].condition = "";
    data.quotes = [order];
    await store.save(0,data);
    const companyId = company.id;
    const internal = {...privileged,"x-bot-view":"internal"};
    const other = {...web,"x-bot-view":"internal"};
    const manager = (await call("/bots/profiles",privileged,{name:"Manager"})).data;
    const specialist = (await call("/bots/profiles",privileged,{name:"Specialist"})).data.bot;
    const ids = {managerBotId:manager.bot.id,specialistBotId:specialist.id};
    const api = async (path:string, body?:unknown, status=200, headers:Headers=internal) =>
      (await call("/bots"+path,headers,body,status)).data;
    const target = {targetModule:"crm",objectId:customer.id};
    const step = {...target,specialistBotId:specialist.id,actionKind:"inspect"};
    const draft = {opId:randomUUID(),managerBotId:manager.bot.id,chatId:manager.homeChat.id,goal:"检查客户跟进",
      budgetLimit:5,maxDepth:1,steps:[{...step,actionKind:"preview",changes:{cityPort:"Cebu"}},
        {...step,targetModule:"orders",objectId:order.id},step]};
    const resolve = (action="approve") => ({action,opId:randomUUID(),expectedVersion:1});
    const preview = (changes:object) => api("/quick-actions/preview",{...target,...ids,changes});
    const apply = (previewId:string,status=200) => api("/quick-actions/apply",{previewId,confirmed:true},status);
    const badge = (suffix="") => api("/decisions/pending?module=crm"+suffix);
    const profile = async () => (await db.query("SELECT * FROM crm_profiles WHERE customer_id=$1",[customer.id])).rows[0];
    await db.query("INSERT INTO crm_profiles(workspace_id,customer_id,needs) VALUES($1,$2,'manual') ON CONFLICT(workspace_id,customer_id) DO UPDATE SET needs='manual'",[workspaceId,customer.id]);

    await t.test("pending decisions, owner approval, sequential retry and immutable successful artifacts",async () => {
      const plan = await api("/plans",draft);
      assert.equal(plan.status,"awaiting_approval");
      assert.equal((await api("/plans",draft)).id,plan.id);
      const path = "/plans/"+plan.id;
      assert.equal((await badge()).count,1);
      assert.equal((await api("/plans?chatId="+manager.homeChat.id)).plans[0].id,plan.id);
      assert.equal((await api("/decisions/pending?module=crm",undefined,200,other)).count,0);
      await api(path,undefined,403,other);
      assert.equal((await badge("&objectId="+customer.id)).decisions[0].payload.planId,plan.id);
      assert.equal((await badge("&objectId=unrelated")).count,0);
      assert.equal((await api("/decisions/pending?module=orders")).count,1);
      await api(path+"/execute",{},403);
      await api(path+"/resolve",resolve(),403,other);
      await api("/decisions/"+plan.decisionId+"/resolve",resolve(),403);
      assert.equal((await db.query("SELECT sum(attempt_count)::int AS n FROM bot_orchestration_steps")).rows[0].n,0);
      assert.equal((await db.query("SELECT * FROM bot_quick_previews")).rowCount,0);
      const approval = resolve();
      assert.equal((await api(path+"/resolve",approval)).status,"approved");
      assert.equal((await api(path+"/resolve",approval)).approvedBy,admin.data.user.id);
      assert.equal((await badge()).count,0);
      await db.query("UPDATE bot_profiles SET core_grants=jsonb_set(core_grants,'{modules,orders}','false') WHERE id=$1",[specialist.id]);
      await api(path+"/execute",{},403);
      const failed = await api(path);
      assert.equal(failed.status,"partial_failed");
      assert.equal(failed.steps[1].retryable,true);
      const first = failed.steps[0];
      assert.ok(first.output.previewId);
      await api(path+"/steps/0/retry",{},409);
      await db.query("UPDATE bot_profiles SET core_grants=$2 WHERE id=$1",[specialist.id,specialist.coreGrants]);
      const done = await api(path+"/steps/1/retry",{});
      assert.equal(done.status,"completed");
      assert.deepEqual(done.steps[0],first);
      assert.deepEqual(done.steps.map((s:{attemptCount:number}) => s.attemptCount),[1,2,1]);
      await api(path+"/execute",{},409);
      assert.equal((await profile()).city_port,null);
      await db.query("UPDATE bot_profiles SET paused=true WHERE id=$1",[specialist.id]);
      assert.equal((await api(path)).steps[0].output,null);
      await db.query("UPDATE bot_profiles SET paused=false WHERE id=$1",[specialist.id]);
      assert.deepEqual((await api(path)).steps[0],first);
      assert.equal((await db.query("SELECT 1 FROM bot_permission_audit WHERE plan_id=$1 AND step_index=1 AND reason='SPECIALIST_DENIED'",[plan.id])).rowCount,1);
      const second = await api("/plans",{...draft,opId:randomUUID()});
      assert.equal((await api("/plans/"+second.id+"/resolve",resolve("reject"))).status,"rejected");
      assert.equal((await badge()).count,0);
      await api("/plans/"+second.id+"/execute",{},403);
    });

    await t.test("a failed artifact transaction rolls back independently and counts against the hard limit",async () => {
      const request = {...draft,opId:randomUUID(),steps:[step,draft.steps[0]],budgetLimit:3};
      const path = "/plans/"+(await api("/plans",request)).id;
      await api(path+"/resolve",resolve());
      await db.query(`CREATE FUNCTION unavailable() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'unavailable'; END $$;
        CREATE TRIGGER unavailable BEFORE INSERT ON bot_quick_previews FOR EACH ROW EXECUTE FUNCTION unavailable()`);
      try {
        const failed = await api(path+"/execute",{});
        assert.equal(failed.status,"partial_failed");
        assert.equal(failed.steps[0].status,"succeeded");
        const spent = await api(path+"/steps/1/retry",{});
        assert.equal(spent.steps[1].attemptCount,2);
        assert.equal(spent.steps[1].retryable,false);
      } finally {
        await db.query("DROP TRIGGER unavailable ON bot_quick_previews; DROP FUNCTION unavailable()");
      }
      assert.equal((await api(path+"/steps/1/retry",{},403)).code,"BUDGET_EXCEEDED");
      assert.equal((await api(path)).steps[1].attemptCount,2);
    });

    await t.test("version conflicts, explicit confirmation, manual protection and concurrent replay",async () => {
      const before = await profile();
      const conflict = await preview({needs:"overwrite",cityPort:"Manila"});
      assert.ok(conflict.diff[0].protectedByManual);
      assert.equal(conflict.diff[0].action,"conflict");
      await apply(conflict.previewId,409);
      const stale = await preview({cityPort:"Manila"});
      assert.deepEqual(await profile(),before);
      await db.query("UPDATE crm_profiles SET version=version+1 WHERE customer_id=$1",[customer.id]);
      await apply(stale.previewId,409);
      const {previewId} = await preview({cityPort:"Manila"});
      await api("/quick-actions/apply",{previewId,confirmed:false},400);
      await api("/quick-actions/apply",{previewId,confirmed:true},403,other);
      await api("/quick-actions/apply",{previewId,confirmed:true,changes:{needs:"overwrite"}},400);
      const [a,b] = await Promise.all([apply(previewId),apply(previewId)]);
      assert.deepEqual(a,b);
      assert.equal((await profile()).city_port,"Manila");
      assert.equal((await profile()).needs,"manual");
      assert.equal((await profile()).version,before.version+2);
      const edited = await preview({cityPort:"Cebu"});
      assert.equal(edited.diff[0].action,"update");
      await db.query("UPDATE crm_profiles SET city_port='Manual',version=version+1 WHERE customer_id=$1",[customer.id]);
      await apply(edited.previewId,409);
      assert.equal((await preview({cityPort:"Cebu"})).diff[0].action,"conflict");
    });

    await t.test("order, chat and KB changes use scoped business writers",async () => {
      const account = randomUUID(), thread = randomUUID(), entry = randomUUID();
      await db.query("INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES($1,$2,$3,'fixture','active')",[account,workspaceId,admin.data.user.id]);
      await db.query("INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid) VALUES($1,$2,$3,'peer')",[thread,workspaceId,account]);
      await db.query("INSERT INTO kb_companies(workspace_id,company_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[workspaceId,companyId]);
      await db.query("INSERT INTO kb_entries(workspace_id,company_id,id,data) VALUES($1,$2,$3,$4)",
        [workspaceId,companyId,entry,{title:"Widget",kind:"fact",content:"Info",status:"active"}]);
      const memberManager = (await api("/profiles",{name:"Member manager"},200,other)).bot;
      const memberSpecialist = (await api("/profiles",{name:"Member specialist"},200,other)).bot;
      const memberIds = {managerBotId:memberManager.id,specialistBotId:memberSpecialist.id};
      const kb = {targetModule:"kb",objectId:entry,companyId,changes:{topic:"Widget"}};
      assert.equal((await api("/quick-actions/preview",{...memberIds,...kb},403,other)).code,"MEMBER_DENIED");
      await api("/quick-actions/preview",{...memberIds,targetModule:"chat",objectId:thread,
        changes:{customerId:customer.id}},403,other);
      await db.query("UPDATE kb_entries SET data=jsonb_set(data,'{status}','\"deprecated\"') WHERE id=$1",[entry]);
      assert.equal((await api("/quick-actions/preview",{...ids,...kb},403)).code,"SOURCE_DENIED");
      await db.query("UPDATE kb_entries SET data=jsonb_set(data,'{status}','\"active\"') WHERE id=$1",[entry]);
      for (const input of [
        {targetModule:"orders",objectId:order.id,changes:{condition:"New condition"}},
        {targetModule:"chat",objectId:thread,changes:{customerId:customer.id}},
        {targetModule:"kb",objectId:entry,companyId,changes:{searchAliases:"Example"}},
      ]) {
        const out = await api("/quick-actions/preview",{...ids,...input});
        assert.equal(out.diff.length,1);
        assert.equal((await apply(out.previewId)).status,"committed");
      }
      assert.equal((await db.query("SELECT customer_id FROM chat_threads WHERE id=$1",[thread])).rows[0].customer_id,customer.id);
      assert.equal((await db.query("SELECT data FROM kb_entries WHERE id=$1",[entry])).rows[0].data.searchAliases,"Example");
      assert.equal((await store.transaction(c => store.stateTx(c))).data?.quotes[0].schemes[0].condition,"New condition");
    });

    await t.test("fail closed for shared, presenting, stale grants, wrong owner, budget and depth",async () => {
      await api("/plans",draft,403,privileged);
      await api("/plans",draft,403,{...internal,"x-presentation-mode":"1"});
      await api("/plans",draft,403,{...internal,referer:base+"/share/test"});
      await api("/plans",draft,403,other);
      await api("/plans",{...draft,budgetLimit:2},403);
      await api("/plans",{...draft,maxDepth:2},403);
      const snap = await preview({cycle:"Weekly"});
      await db.query("UPDATE bot_profiles SET scope_version=scope_version+1 WHERE id=$1",[manager.bot.id]);
      await apply(snap.previewId,409);
      await db.query("UPDATE bot_profiles SET core_grants='{}' WHERE id=$1",[manager.bot.id]);
      assert.equal((await preview({cycle:"Weekly"})).diff.length,1);
      await db.query(`UPDATE bot_profiles SET core_grants='{"enabled":true,"modules":{"crm":true}}' WHERE id=$1`,[manager.bot.id]);
      const plan = () => ({...draft,opId:randomUUID()});
      assert.equal((await api("/plans",plan())).status,"awaiting_approval");
      await apply((await preview({cycle:"Weekly"})).previewId);
      assert.equal((await profile()).cycle,"Weekly");
      await db.query("UPDATE bot_profiles SET paused=true WHERE id=$1",[manager.bot.id]);
      await api("/plans",plan(),403);
      await api("/quick-actions/preview",{...ids,...target,changes:{cycle:"Daily"}},403);
      await db.query(`UPDATE bot_profiles SET paused=false,core_grants='{"enabled":false}' WHERE id=$1`,[manager.bot.id]);
      await api("/plans",plan(),403);
      await api("/quick-actions/preview",{...ids,...target,changes:{cycle:"Weekly"}},403);
      process.env.QUOTE_OPEN_ACCESS="1";
      try {
        await api("/plans",draft,403);
        await apply(snap.previewId,403);
        await api("/decisions/pending?module=crm",undefined,403);
      } finally { process.env.QUOTE_OPEN_ACCESS="0"; }
    });
    const sql = await readFile(new URL("../migrations.sql",import.meta.url),"utf8");
    for (let i=0;i<2;i++) await db.query(sql);
    assert.equal((await db.query("SELECT 1 FROM bot_orchestration_plans WHERE status='completed'")).rowCount,1);
  } finally {
    await app.close();
  }
});
