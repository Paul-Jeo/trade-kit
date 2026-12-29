import assert from "node:assert/strict";
import test from "node:test";
import type { ProspectAutopilotResult, ProspectCandidate } from "../../src/prospect-types.ts";
import { pgBin } from "../../tests/runtime.ts";
import { isolatedPg } from "../prospecting/pg-fixture.ts";
import type { Providers } from "../prospecting/service.ts";
import type { ProspectAutopilotSkills } from "./prospecting-autopilot.ts";

test("prospecting_autopilot runs 1->2->3->4 directly into prospecting tables with Bot permission, PAUL-8 seam, hard gates, and idempotency", async t => {
  await isolatedPg(t, pgBin);
  const { createApi } = await import("../api.ts");
  const { store, workspaceId } = await import("../store.ts");
  const { botsApi, createBotsApi } = await import("./api.ts");
  const { prospectingApi, createProspectingApi } = await import("../prospecting/api.ts");
  const { research, prospect } = await import("../prospecting/service.ts");
  const { batchGenerateOutreachDrafts } = await import("../prospecting/outreach.ts");

  let candidates: ProspectCandidate[] = [];
  let sendCalls = 0;
  const providers: Providers = {
    publicWeb: async () => candidates,
  };
  let researchSkillCalls = 0;
  let findSkillCalls = 0;
  let draftSkillCalls = 0;
  const skillSeam: Partial<ProspectAutopilotSkills> = {
    prospect_research: async (member, input, p) => {
      researchSkillCalls += 1;
      return research(member, input, p);
    },
    prospect_find: async (member, query, p) => {
      findSkillCalls += 1;
      return prospect(member, query, p);
    },
    prospect_draft: async (member, input) => {
      draftSkillCalls += 1;
      const result = await batchGenerateOutreachDrafts(member, input);
      return {
        items: result.items.map((item, idx) => ({
          ...item,
          generation: idx === 0 && draftSkillCalls > 1 ? ("existing" as const) : ("model" as const),
        })),
      };
    },
  };

  const wiredBotsApi = createBotsApi({ prospectingProviders: providers, prospectSkills: skillSeam });
  const wiredProspectApi = createProspectingApi(providers);
  t.mock.method(botsApi, "middleware", wiredBotsApi.middleware);
  t.mock.method(prospectingApi, "middleware", wiredProspectApi.middleware);

  const app = await createApi();
  try {
    await store.migrate();
    const db = store.pool;
    await db.query(
      `INSERT INTO workspace_state(workspace_id,data) VALUES($1,$2)
       ON CONFLICT (workspace_id) DO UPDATE SET data=EXCLUDED.data`,
      [workspaceId, JSON.stringify({ companies: [{ id: "seller", name: "测试贸易", disabled: false }, { id: "other", name: "另一公司", disabled: false }], customers: [] })],
    );

    const addr = await app.listen({ host: "127.0.0.1", port: 0 });
    const origin = addr;
    const baseHeaders = { Origin: origin, "Content-Type": "application/json" };

    async function auth(path: string, name: string, cookie = "") {
      const res = await fetch(addr + "/api/" + path, {
        method: "POST",
        headers: { ...baseHeaders, Cookie: cookie },
        body: JSON.stringify({ name, password: "Password123!", ...(path === "members" ? { role: "member" } : {}) }),
      });
      const body = (await res.json()) as { user?: { id: string } };
      assert.equal(res.status, 200, `${path} -> ${res.status}: ${JSON.stringify(body)}`);
      return { id: body.user?.id ?? "", cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
    }

    const owner = await auth("setup", "Owner");
    await auth("members", "Stranger", owner.cookie);
    const stranger = await auth("login", "Stranger");

    async function callBots(path: string, cookie: string, body?: object, expected = 200, extra: Record<string, string> = {}) {
      const res = await fetch(addr + "/api/bots" + path, {
        method: body ? "POST" : "GET",
        headers: { ...baseHeaders, Cookie: cookie, "X-Bot-View": "internal", ...extra },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      assert.equal(res.status, expected, `${path} -> ${res.status}: ${JSON.stringify(data)}`);
      return data;
    }

    async function callProspect(path: string, cookie: string, body?: object, expected = 200) {
      const res = await fetch(addr + "/api/prospecting/" + path, {
        method: body ? "POST" : "GET",
        headers: { ...baseHeaders, Cookie: cookie, "X-Prospecting-View": "internal" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      assert.equal(res.status, expected, `${path} -> ${res.status}: ${JSON.stringify(data)}`);
      return data;
    }

    // 1. Workflow catalog endpoint exposes prospecting_autopilot and blocks share / missing internal header
    const catalog = await callBots("/workflows", owner.cookie);
    assert.equal(catalog.workflows[0].key, "prospecting_autopilot");
    assert.equal(catalog.workflows[0].requiresNeedsYouApproval, false);
    await callBots("/workflows", owner.cookie, undefined, 403, { "X-Bot-View": "" });
    await callBots("/workflows", owner.cookie, undefined, 403, { Referer: origin + "/share/abc" });

    // Create owner's bot + chat
    const ws = await callBots("/workspace", owner.cookie);
    const botId = ws.bots[0].id as string;
    const homeChatId = ws.chats[0].id as string;

    // 2. Member isolation: stranger cannot run owner's bot
    await callBots(
      "/workflows/prospecting_autopilot/run",
      stranger.cookie,
      { opId: "autopilot-cross-1", botId, productName: "光伏板", currentCompanyId: "seller" },
      403,
    );

    // 3. Plan-only or prospecting-disabled bot denied and audited
    await db.query(
      `UPDATE bot_profiles SET settings_json = jsonb_set(coalesce(settings_json,'{}'::jsonb), '{permissionMode}', '"plan"') WHERE id=$1`,
      [botId],
    );
    await callBots(
      "/workflows/prospecting_autopilot/run",
      owner.cookie,
      { opId: "autopilot-ro-1", botId, productName: "光伏板", currentCompanyId: "seller" },
      403,
    );
    await db.query(
      `UPDATE bot_profiles SET settings_json = jsonb_set(coalesce(settings_json,'{}'::jsonb), '{permissionMode}', '"default"'),
        core_grants = jsonb_set(core_grants, '{modules,prospecting}', 'false') WHERE id=$1`,
      [botId],
    );
    await callBots(
      "/workflows/prospecting_autopilot/run",
      owner.cookie,
      { opId: "autopilot-mod-1", botId, productName: "光伏板", currentCompanyId: "seller" },
      403,
    );
    const audits = await db.query(
      `SELECT reason FROM bot_permission_audit WHERE workspace_id=$1 AND member_id=$2 AND operation='prospecting_autopilot' ORDER BY created_at`,
      [workspaceId, owner.id],
    );
    assert.deepEqual(
      audits.rows.map((r: { reason: string }) => r.reason),
      ["BOT_PLAN_ONLY", "PROSPECTING_MODULE_DENIED"],
    );
    await db.query(
      `UPDATE bot_profiles SET core_grants = jsonb_set(core_grants, '{modules,prospecting}', 'true') WHERE id=$1`,
      [botId],
    );

    // 4. Mailbox not configured -> runs 1->2->3->4a into real tables, honestly marks send blocked (never fakes sent)
    candidates = [
      {
        companyName: "Saigon Solar Co",
        domain: "saigonsolar.test",
        email: "buyer@saigonsolar.test",
        country: "越南",
        url: "https://saigonsolar.test/about",
        excerpt: "Solar panel importer purchasing contact buyer@saigonsolar.test",
        lineRef: "L1",
      },
      {
        companyName: "NoMail Solar Ltd",
        domain: "nomail.test",
        country: "越南",
        url: "https://nomail.test/about",
        excerpt: "Solar distributor without public email",
        lineRef: "L2",
      },
    ];

    const blockedRun = (await callBots("/workflows/prospecting_autopilot/run", owner.cookie, {
      opId: "autopilot-nomail-1",
      botId,
      chatId: homeChatId,
      productName: "光伏板",
      region: "越南",
      currentCompanyId: "seller",
    })) as ProspectAutopilotResult;

    assert.equal(researchSkillCalls, 1);
    assert.equal(findSkillCalls, 1);
    assert.equal(draftSkillCalls, 1);
    assert.equal(blockedRun.status, "blocked");
    assert.equal(blockedRun.analyticsUrl, "/prospecting/followups");
    assert.equal(blockedRun.stages.research.selectedHsCode, "854143");
    assert.equal(blockedRun.stages.find.newCompanyCount, 2);
    assert.equal(blockedRun.stages.screen.selectedLeadIds.length, 1);
    assert.equal(blockedRun.stages.screen.skippedNoEmailCount, 1);
    assert.equal(blockedRun.stages.draft.createdCount, 1);
    assert.equal(blockedRun.stages.draft.reusedExistingCount, 0);
    assert.equal(blockedRun.stages.send.status, "blocked");
    assert.equal(blockedRun.stages.send.sentCount, 0);
    assert.match(blockedRun.stages.send.blockedReason ?? "", /未绑定 Gmail \/ MCP/);

    // Verify artifacts landed directly in prospecting tables without any Needs You approval record
    const decisions = await db.query(`SELECT count(*)::int AS n FROM bot_decisions WHERE workspace_id=$1`, [workspaceId]);
    assert.equal(decisions.rows[0].n, 0);
    const reports = (await callProspect("workspace", owner.cookie)).reports;
    assert.equal(reports.length, 1);

    // 5. Verify all 4 dossier dimensions for Saigon Solar Co so real-time 8 gates pass, bind Gmail/MCP mailbox, and re-run
    const leadId = blockedRun.stages.screen.selectedLeadIds[0];
    for (const [dimensionKey, sourceKind, excerpt] of [
      ["company_identity", "company_registry", "Saigon Solar Co official registration"],
      ["product_fit", "public_web", "Distributes solar panels and inverters"],
      ["direct_import_signal", "trade_record", "Imported 854143 solar modules from China"],
      ["contact_channel", "public_web", "Purchasing contact buyer@saigonsolar.test"],
    ] as const) {
      await callProspect(`leads/${leadId}/evidences`, owner.cookie, {
        dimensionKey,
        sourceKind,
        verdict: "supports",
        url: "https://saigonsolar.test/" + dimensionKey,
        excerpt,
        lineRef: "L1",
      }, 201);
    }

    // Bind mailbox to wrong company first -> blocked honestly
    providers.mailbox = { senderEmail: "sales@example.test", mailChannel: "gmail_mcp", companyId: "other" };
    providers.mailSender = {
      send: async () => {
        sendCalls += 1;
        return {
          providerMessageId: "mcp-msg-1",
          providerThreadId: "mcp-thr-1",
          senderEmail: "sales@example.test",
          mailChannel: "gmail_mcp",
          sentAt: new Date().toISOString(),
        };
      },
    };
    const wrongCoRun = (await callBots("/workflows/prospecting_autopilot/run", owner.cookie, {
      opId: "autopilot-wrongco-1",
      botId,
      productName: "光伏板",
      region: "越南",
      currentCompanyId: "seller",
    })) as ProspectAutopilotResult;
    assert.equal(wrongCoRun.status, "blocked");
    assert.equal(sendCalls, 0);
    // PAUL-8 seam: reused existing draft is NOT counted as newly created
    assert.equal(wrongCoRun.stages.draft.reusedExistingCount, 1);
    assert.equal(wrongCoRun.stages.draft.createdCount, 0);

    // Bind mailbox to matching company -> end-to-end send succeeds & updates analytics + followups
    providers.mailbox = { senderEmail: "sales@example.test", mailChannel: "gmail_mcp", companyId: "seller" };
    const sentRun = (await callBots("/workflows/prospecting_autopilot/run", owner.cookie, {
      opId: "autopilot-live-1",
      botId,
      chatId: homeChatId,
      productName: "光伏板",
      region: "越南",
      currentCompanyId: "seller",
    })) as ProspectAutopilotResult;
    assert.equal(sentRun.status, "completed");
    assert.equal(sentRun.stages.send.status, "succeeded");
    assert.equal(sentRun.stages.send.sentCount, 1);
    assert.equal(sendCalls, 1);

    // Replaying with the exact same opId is idempotent and does NOT trigger a second external send
    const replayRun = (await callBots("/workflows/prospecting_autopilot/run", owner.cookie, {
      opId: "autopilot-live-1",
      botId,
      productName: "光伏板",
      region: "越南",
      currentCompanyId: "seller",
    })) as ProspectAutopilotResult;
    assert.equal(replayRun.stages.send.sentCount, 1);
    assert.equal(sendCalls, 1);

    // Tab 5 analytics reflects the sent lead immediately
    const analytics = await callProspect("analytics", owner.cookie);
    assert.equal(analytics.sentCount, 1);
    assert.equal(analytics.unbouncedCount, 1);

    // Chat history received autopilot summary messages
    const chatMessages = await callBots(`/chats/${homeChatId}/messages`, owner.cookie);
    assert.ok(chatMessages.messages.some((m: { content: string }) => m.content.includes("一键开发客户")));
  } finally {
    await app.close();
  }
});
