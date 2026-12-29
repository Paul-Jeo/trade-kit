import { existsSync } from "node:fs";
import { isProspectSource, isValidOutreachEmail, researchInput } from "../../src/prospect-rules.ts";
import type {
  BatchGenerateOutreachInput,
  BatchGenerateOutreachResult,
  BatchSendOutreachInput,
  BatchSendOutreachResult,
  BotWorkflowDescriptor,
  MarketResearchReport,
  ProspectAutopilotResult,
  ProspectBatch,
  ProspectQuery,
  ProspectSource,
  ResearchInput,
} from "../../src/prospect-types.ts";
import { ApiError } from "../api-error.ts";
import { listLeads } from "../prospecting/dossier.ts";
import { mailProviders } from "../prospecting/mail-providers.ts";
import { batchGenerateOutreachDrafts, batchSendOutreachDrafts } from "../prospecting/outreach.ts";
import { prospect, research, type Providers } from "../prospecting/service.ts";
import { store, workspaceId } from "../store.ts";
import { ownerKey, transaction } from "./scheduler.ts";
import { bad, fields, number, operation, uuid, type Actor } from "./validation.ts";
import { appendBotChatMessage, ownedBot } from "./workspace-bots.ts";

export interface ProspectAutopilotSkills {
  prospect_research: (member: string, input: ResearchInput, providers?: Providers) => Promise<MarketResearchReport>;
  prospect_find: (member: string, query: ProspectQuery, providers?: Providers) => Promise<ProspectBatch>;
  prospect_draft: (
    member: string,
    input: BatchGenerateOutreachInput,
    providers?: Providers,
  ) => Promise<BatchGenerateOutreachResult>;
  prospect_send: (
    member: string,
    input: BatchSendOutreachInput,
    providers: Providers,
  ) => Promise<BatchSendOutreachResult>;
}

export interface ProspectingAutopilotOptions {
  prospectingProviders?: Providers;
  prospectSkills?: Partial<ProspectAutopilotSkills>;
}

export const PROSPECTING_AUTOPILOT_WORKFLOW: BotWorkflowDescriptor = {
  key: "prospecting_autopilot",
  title: "一键开发客户",
  description: "自动串联市场调研、客户寻找、自动筛选、批量生成并经绑定的 Gmail / MCP 邮箱发送开发信，产物直落主动获客各页并在触达分析查看结果。",
  steps: ["prospect_research", "prospect_find", "prospect_draft", "prospect_send"],
  requiresNeedsYouApproval: false,
  resultUrl: "/prospecting/followups",
};

export const BUILT_IN_BOT_WORKFLOWS: readonly BotWorkflowDescriptor[] = [
  PROSPECTING_AUTOPILOT_WORKFLOW,
];

function cleanOptionalText(value: unknown, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max || /[\0\ud800-\udfff]/u.test(value)) bad();
  return value.trim();
}

function cleanStringArray(value: unknown, maxItems: number, maxLen: number): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > maxItems) bad();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length > maxLen || /[\0\ud800-\udfff]/u.test(item)) bad();
    const trimmed = item.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

// Dynamically bridges to PAUL-8's server/prospecting/skills.ts when present while preserving fallback signatures.
let cachedExternalSkills: Partial<ProspectAutopilotSkills> | null | undefined;
async function loadExternalProspectSkills(): Promise<Partial<ProspectAutopilotSkills>> {
  if (cachedExternalSkills !== undefined) return cachedExternalSkills ?? {};
  const skillsUrl = new URL("../prospecting/skills.ts", import.meta.url);
  if (!existsSync(skillsUrl)) {
    cachedExternalSkills = null;
    return {};
  }
  try {
    const mod = (await import(skillsUrl.href)) as { prospectSkills?: Partial<ProspectAutopilotSkills> };
    const bag = mod?.prospectSkills;
    cachedExternalSkills = bag && typeof bag === "object" ? bag : null;
    return cachedExternalSkills ?? {};
  } catch {
    cachedExternalSkills = null;
    return {};
  }
}

export async function resolveProspectSkills(
  override?: Partial<ProspectAutopilotSkills>,
): Promise<ProspectAutopilotSkills> {
  const external = await loadExternalProspectSkills();
  return {
    prospect_research: override?.prospect_research ?? external.prospect_research ?? research,
    prospect_find: override?.prospect_find ?? external.prospect_find ?? prospect,
    prospect_draft:
      override?.prospect_draft ??
      external.prospect_draft ??
      ((member, input) => batchGenerateOutreachDrafts(member, input)),
    prospect_send: override?.prospect_send ?? external.prospect_send ?? batchSendOutreachDrafts,
  };
}

async function auditAutopilotDeny(a: Actor, reason: string) {
  await transaction(a, c =>
    c.query(
      `INSERT INTO bot_permission_audit(workspace_id,member_id,operation,reason) VALUES($1,$2,'prospecting_autopilot',$3)`,
      [...ownerKey(a), reason],
    ),
  );
}

function formatAutopilotSummary(result: ProspectAutopilotResult): string {
  const { research: r, find: f, screen: sc, draft: d, send: s } = result.stages;
  const lines = [
    `「一键开发客户」执行完成（状态：${
      result.status === "completed" ? "已全部完成" : result.status === "partial" ? "部分完成" : "已拦截待处理"
    }）`,
    `1. 市场调研：已落盘报告${r.selectedHsCode ? `（候选 HS ${r.selectedHsCode}，共 ${r.hsCandidateCount} 项）` : ""}`,
    `2. 客户寻找：来源 ${f.effectiveSource}，抓取 ${f.rawHitCount} 条，新增企业 ${f.newCompanyCount} 家`,
    `3. 自动筛选：候选 ${sc.candidateCount} 家，选中 ${sc.selectedLeadIds.length} 家（跳过禁联 ${sc.skippedDncCount}、无邮箱 ${sc.skippedNoEmailCount}）`,
    `4. 开发信拟定：新建 ${d.createdCount} 封，复用已有草稿 ${d.reusedExistingCount} 封${d.failedCount ? `，失败 ${d.failedCount} 封` : ""}`,
  ];
  if (s.status === "blocked" && s.blockedReason) {
    lines.push(`5. 开发信发送：未发送（${s.blockedReason}）`);
  } else if (s.status === "skipped") {
    lines.push("5. 开发信发送：已跳过");
  } else {
    lines.push(`5. 开发信发送：已发出 ${s.sentCount} 封${s.failedCount ? `，失败或门禁拦截 ${s.failedCount} 封` : ""}`);
  }
  lines.push("产物已直落主动获客各页，可前往「触达分析」（/prospecting/followups）查看发送与回复情况。");
  return lines.join("\n");
}

export async function runProspectingAutopilot(
  a: Actor,
  raw: unknown,
  options: ProspectingAutopilotOptions = {},
): Promise<ProspectAutopilotResult> {
  fields(raw, [
    "opId",
    "botId",
    "chatId",
    "productName",
    "region",
    "customerProfile",
    "keywords",
    "sourceMode",
    "query",
    "urls",
    "currentCompanyId",
    "maxLeads",
    "autoSend",
  ]);
  const opId = operation(raw.opId);
  const botId = uuid(raw.botId);
  const chatId = raw.chatId === undefined ? undefined : uuid(raw.chatId);
  const currentCompanyId = cleanOptionalText(raw.currentCompanyId, 512);
  if (!currentCompanyId) bad();

  let validatedResearch: ResearchInput;
  try {
    validatedResearch = researchInput({
      productName: typeof raw.productName === "string" ? raw.productName : "",
      region: cleanOptionalText(raw.region, 100),
      customerProfile: cleanOptionalText(raw.customerProfile, 300),
      keywords: cleanStringArray(raw.keywords, 20, 80),
    });
  } catch (error) {
    throw new ApiError(400, error instanceof Error ? error.message : "请检查调研产品信息");
  }

  const sourceMode: ProspectSource = raw.sourceMode === undefined ? "public_web" : (raw.sourceMode as ProspectSource);
  if (!isProspectSource(sourceMode) || sourceMode === "controlled_maps") {
    throw new ApiError(400, "一键开发客户不支持手工受控地图模式，请选用公开网页或找客工作流来源");
  }
  const urls = cleanStringArray(raw.urls, 12, 2048);
  const maxLeads = raw.maxLeads === undefined ? 10 : number(raw.maxLeads, 1, 50);
  if (raw.autoSend !== undefined && typeof raw.autoSend !== "boolean") bad();
  const autoSend = raw.autoSend ?? true;
  const query =
    cleanOptionalText(raw.query, 200) ||
    [validatedResearch.productName, validatedResearch.region, validatedResearch.customerProfile]
      .filter(Boolean)
      .join(" ")
      .slice(0, 200);

  // Enforce Bot ownership, pause state, core_grants (prospecting module + direct write + company scope), chat ownership, and active company check.
  const denyAutopilot = (code: string, message: string): never => {
    throw Object.assign(new ApiError(403, message), { code });
  };
  try {
    await transaction(a, async c => {
      const bot = await ownedBot(c, a, botId, false);
      if (bot.paused) denyAutopilot("BOT_PAUSED", "当前 Bot 已暂停，无法执行一键开发客户");
      if (bot.permissionMode === "plan") {
        denyAutopilot("BOT_PLAN_ONLY", "当前 Bot 处于只读规划模式，无法执行一键开发客户");
      }
      const grants = bot.coreGrants;
      if (!grants || !grants.enabled) {
        return denyAutopilot("BOT_GRANTS_DISABLED", "当前 Bot 未开启业务数据访问权限，无法执行一键开发客户");
      }
      if (!grants.modules.prospecting) {
        denyAutopilot("PROSPECTING_MODULE_DENIED", "当前 Bot 未开启「主动获客」模块授权");
      }
      if (grants.writeMode !== "direct") {
        denyAutopilot("BOT_WRITE_MODE_PROPOSE_ONLY", "当前 Bot 仅允许提交提案，未授权直接写入并执行一键开发客户");
      }
      if (!grants.allowAllCompanies && !grants.companyIds.includes(currentCompanyId)) {
        denyAutopilot("BOT_COMPANY_DENIED", "当前 Bot 无权代表所选发件公司执行一键开发客户");
      }
      if (chatId) {
        const chat = await c.query(
          `SELECT 1 FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 AND bot_id=$4`,
          [workspaceId, a.owner, chatId, botId],
        );
        if (!chat.rowCount) denyAutopilot("CHAT_DENIED", "目标对话不属于当前 Bot");
      }
      const company = await c.query(
        `SELECT 1 FROM workspace_state w, jsonb_to_recordset(w.data->'companies') company(id text, disabled boolean)
         WHERE w.workspace_id=$1 AND company.id=$2 AND company.disabled IS NOT TRUE`,
        [workspaceId, currentCompanyId],
      );
      if (!company.rowCount) throw new ApiError(400, "当前发件公司无效或已停用");
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      const code = "code" in error && typeof error.code === "string" ? error.code : "FORBIDDEN";
      await auditAutopilotDeny(a, code);
    }
    throw error;
  }

  const member = a.owner;
  const baseProviders: Providers = options.prospectingProviders ?? {};
  const skills = await resolveProspectSkills(options.prospectSkills);

  // Stage 1: Market Research (persists to prospect_market_research)
  const report = await skills.prospect_research(member, validatedResearch, baseProviders);

  // Stage 2: Lead Discovery (persists to prospect_batches / hits / leads with 7 buckets)
  const batch = await skills.prospect_find(member, { query, sourceMode, urls }, baseProviders);

  // Stage 3: Automatic Screening (active leads from this batch, excluding DNC & missing email)
  const batchLeadIds = new Set(batch.hits.flatMap(hit => (hit.leadId ? [hit.leadId] : [])));
  const allLeads = await listLeads(member);
  const batchLeads = allLeads.filter(lead => batchLeadIds.has(lead.id) && lead.status === "active");
  let skippedDncCount = 0;
  let skippedNoEmailCount = 0;
  const selectedLeadIds: string[] = [];
  for (const lead of batchLeads) {
    if (lead.dnc) {
      skippedDncCount += 1;
      continue;
    }
    if (!lead.email || !isValidOutreachEmail(lead.email)) {
      skippedNoEmailCount += 1;
      continue;
    }
    if (selectedLeadIds.length < maxLeads) selectedLeadIds.push(lead.id);
  }

  // Stage 4a: Batch Draft Generation (distinguishes PAUL-8's `existing` from newly generated drafts)
  let createdCount = 0;
  let reusedExistingCount = 0;
  const draftFailedItems: { leadId: string; error: string }[] = [];
  const draftIds: string[] = [];
  const versions: Record<string, number> = {};

  if (selectedLeadIds.length > 0) {
    const autopilotSendOpId = "autopilot:" + opId;
    const priorDrafts = (
      await store.pool.query<{ id: string; leadId: string; version: number }>(
        `SELECT id, lead_id AS "leadId", version FROM prospect_outreach_drafts
         WHERE workspace_id=$1 AND member_id=$2 AND lead_id=ANY($3) AND send_op_id=$4`,
        [workspaceId, member, selectedLeadIds, autopilotSendOpId],
      )
    ).rows;
    const priorByLead = new Map(priorDrafts.map(row => [row.leadId, row]));
    const toDraftLeadIds = selectedLeadIds.filter(id => !priorByLead.has(id));
    for (const prior of priorDrafts) {
      reusedExistingCount += 1;
      draftIds.push(prior.id);
      versions[prior.id] = prior.version;
    }
    if (toDraftLeadIds.length > 0) {
      const generated = await skills.prospect_draft(
        member,
        { leadIds: toDraftLeadIds, senderCompanyId: currentCompanyId, currentCompanyId },
        baseProviders,
      );
      for (const item of generated.items) {
        if (item.ok && item.draft) {
          if (item.generation === "existing") reusedExistingCount += 1;
          else createdCount += 1;
          draftIds.push(item.draft.id);
          versions[item.draft.id] = item.draft.version;
        } else {
          draftFailedItems.push({ leadId: item.leadId, error: item.error || "生成草稿失败" });
        }
      }
    }
  }

  // Stage 4b: Bound Gmail/MCP Batch Send (strict gates, idempotency, company isolation, never fake success)
  let sendStatus: ProspectAutopilotResult["stages"]["send"]["status"] = "skipped";
  let sentCount = 0;
  let sendBlockedReason: string | undefined;
  const sendFailedItems: { draftId: string; error: string }[] = [];

  if (autoSend && draftIds.length > 0) {
    let mail: Providers;
    try {
      mail = await mailProviders(member, baseProviders);
    } catch (error) {
      sendStatus = "blocked";
      sendBlockedReason = error instanceof ApiError ? error.message : "邮箱配置不可用，请联系管理员检查绑定";
      mail = {};
    }
    if (sendStatus !== "blocked") {
      if (!mail.mailSender) {
        sendStatus = "blocked";
        sendBlockedReason = "未绑定 Gmail / MCP 发件邮箱，开发信已保存为草稿，请绑定邮箱后前往「开发信草稿」发送";
      } else if (mail.mailbox && mail.mailbox.companyId !== currentCompanyId) {
        await auditAutopilotDeny(a, "MAILBOX_COMPANY_MISMATCH");
        sendStatus = "blocked";
        sendBlockedReason = "当前绑定邮箱所属公司与发件公司不一致，已拦截自动发信";
      } else {
        const sent = await skills.prospect_send(
          member,
          {
            opId: "autopilot:" + opId,
            draftIds,
            versions,
            finalizeAndSend: true,
            currentCompanyId,
            senderEmail: mail.mailbox?.senderEmail,
            mailChannel: mail.mailbox?.mailChannel,
          },
          mail,
        );
        for (const item of sent.items) {
          if (item.ok) sentCount += 1;
          else sendFailedItems.push({ draftId: item.draftId, error: item.error || "发送未完成，请核对草稿门禁" });
        }
        sendStatus =
          sendFailedItems.length === 0 ? "succeeded" : sentCount > 0 ? "partial" : "blocked";
      }
    }
  }

  const overallStatus: ProspectAutopilotResult["status"] =
    sendStatus === "blocked"
      ? "blocked"
      : sendStatus === "partial" || draftFailedItems.length > 0
        ? "partial"
        : "completed";

  const result: ProspectAutopilotResult = {
    workflowKey: "prospecting_autopilot",
    opId,
    status: overallStatus,
    summary: "",
    analyticsUrl: "/prospecting/followups",
    outreachUrl: "/prospecting/outreach",
    stages: {
      research: {
        status: "succeeded",
        reportId: report.id,
        selectedHsCode: report.selectedHsCode,
        hsCandidateCount: report.hsCandidates.length,
      },
      find: {
        status: "succeeded",
        batchId: batch.id,
        effectiveSource: batch.effectiveSource,
        rawHitCount: batch.rawHitCount,
        newCompanyCount: batch.counts.new_company,
        fallbackReason: batch.fallbackReason,
      },
      screen: {
        status: selectedLeadIds.length > 0 ? "succeeded" : "skipped",
        candidateCount: batchLeads.length,
        selectedLeadIds,
        skippedDncCount,
        skippedNoEmailCount,
      },
      draft: {
        status:
          selectedLeadIds.length === 0
            ? "skipped"
            : draftFailedItems.length === 0
              ? "succeeded"
              : draftIds.length > 0
                ? "partial"
                : "failed",
        attemptedCount: selectedLeadIds.length,
        createdCount,
        reusedExistingCount,
        failedCount: draftFailedItems.length,
        draftIds,
        failedItems: draftFailedItems,
      },
      send: {
        status: sendStatus,
        attemptedCount: autoSend ? draftIds.length : 0,
        sentCount,
        failedCount: sendFailedItems.length,
        ...(sendBlockedReason ? { blockedReason: sendBlockedReason } : {}),
        failedItems: sendFailedItems,
      },
    },
  };
  result.summary = formatAutopilotSummary(result);

  if (chatId) {
    await transaction(a, async c => {
      await appendBotChatMessage(c, a, chatId, {
        role: "assistant",
        content: result.summary,
        status: overallStatus === "blocked" ? "error" : "done",
      });
    });
  }

  return result;
}
