import type { IncomingMessage, ServerResponse } from "node:http";
import type { Connect } from "vite";
import type {
  BotChatSuggestInput,
  BotChatTurnEvent,
  BotChatTurnInput,
  BotChatTurnResult,
  BotProviderId,
  BotSaveProviderApiAccountInput,
} from "../../src/bot-desktop-bridge.ts";
import { ApiError } from "../api-error.ts";
import { defineApi, jsonReply, readJson, uuidPattern } from "../api-plugin.ts";
import { checkOrigin, checkWrite, openUser, requestUser, type User } from "../auth.ts";
import { bodyBudget } from "../http/budget.ts";
import { isLoopback, requestUrl } from "../http/guards.ts";
import { store, workspaceId } from "../store.ts";
import { getLocalCliBridge, LocalCliBridge, LocalCliError } from "./local-cli-bridge.ts";
import { transaction } from "./scheduler.ts";
import { actor } from "./validation.ts";
import { appendBotChatMessage, ensureBotWorkspaceTables } from "./workspace-bots.ts";

const LOCAL_BRIDGE_PREFIX = "/api/local-bot-bridge";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function isLoopbackHostHeader(rawHost: string | undefined): boolean {
  if (!rawHost) return true;
  try {
    const parsed = new URL(`http://${rawHost}`);
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isLocalCliBridgeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VELA_LOCAL_CLI_BRIDGE !== "0";
}

export function assertLocalCliBridgeAllowed(req: IncomingMessage, env: NodeJS.ProcessEnv = process.env): void {
  if (!isLocalCliBridgeEnabled(env)) {
    throw new ApiError(403, "本机 CLI 桥接已禁用");
  }
  if (!isLoopback(req)) {
    throw new ApiError(403, "本机 CLI 桥接仅允许回环地址访问");
  }
  if (req.headers.forwarded || req.headers["x-forwarded-for"] || req.headers["x-real-ip"]) {
    throw new ApiError(403, "本机 CLI 桥接拒绝经由代理转发的请求");
  }
  if (!isLoopbackHostHeader(req.headers.host)) {
    throw new ApiError(403, "本机 CLI 桥接仅允许本机 Host 访问");
  }
}

async function defaultLoadWorkspaceContext(user: User, companyId?: string): Promise<string> {
  try {
    const stateRes = await store.pool.query<{ data: Record<string, unknown> }>(
      "SELECT data FROM workspace_state WHERE workspace_id=$1 LIMIT 1",
      [workspaceId],
    );
    const data = stateRes.rows[0]?.data;
    const parts: string[] = [];
    if (data && typeof data === "object") {
      const companies = Array.isArray(data.companies)
        ? (data.companies as Array<{ id?: string; name?: string }>)
        : [];
      const activeCompany = (companyId ? companies.find((c) => c.id === companyId) : companies[0]) ?? companies[0];
      if (activeCompany?.name) parts.push(`当前主体公司：${activeCompany.name}`);
      const products = Array.isArray(data.productLibrary)
        ? (data.productLibrary as Array<{ name?: string; model?: string; price?: string }>)
        : [];
      if (products.length > 0) {
        const sample = products
          .slice(0, 8)
          .map((p) => [p.name, p.model, p.price].filter(Boolean).join(" / "))
          .join("；");
        parts.push(`产品库（共 ${products.length} 项）：${sample}`);
      }
      const customers = Array.isArray(data.customers)
        ? (data.customers as Array<{ name?: string; disabled?: boolean }>).filter((c) => !c.disabled)
        : [];
      if (customers.length > 0) {
        parts.push(`客户数：${customers.length} 位`);
      }
    }
    if (uuidPattern.test(user.id)) {
      const prospectRes = await store.pool.query<{ total: string }>(
        "SELECT count(*)::text AS total FROM prospect_leads WHERE workspace_id=$1 AND member_id=$2",
        [workspaceId, user.id],
      ).catch(() => null);
      const leadTotal = Number(prospectRes?.rows[0]?.total ?? 0);
      if (leadTotal > 0) parts.push(`拓客线索数：${leadTotal} 条`);
    }
    return parts.join("\n");
  } catch {
    return "";
  }
}

async function defaultPersistRunReply(params: {
  req: IncomingMessage;
  user: User;
  chatId: string;
  automationId?: string;
  result: BotChatTurnResult;
}): Promise<void> {
  if (!uuidPattern.test(params.user.id) || !uuidPattern.test(params.chatId)) return;
  await ensureBotWorkspaceTables();
  const a = actor(params.req, params.user);
  const content = params.result.ok
    ? params.result.text || "（已完成，无文本回复）"
    : params.result.error || "本地执行未完成，请重试。";
  const status = params.result.ok ? "done" : params.result.code === "cancelled" ? "cancelled" : "error";

  await transaction(a, async (c) => {
    await appendBotChatMessage(c, a, params.chatId, {
      role: "assistant",
      content,
      status,
      ...(params.result.codexThreadId ? { codexThreadId: params.result.codexThreadId } : {}),
    });
    if (params.automationId && uuidPattern.test(params.automationId)) {
      const lastStatus = params.result.ok ? "本地 CLI 运行完成" : `运行失败：${content.slice(0, 120)}`;
      await c.query(
        `UPDATE bot_automations SET last_run_at=now(), last_status=$4, updated_at=now()
         WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`,
        [workspaceId, a.owner, params.automationId, lastStatus],
      );
    }
  });
}

// IncomingMessage closes when the POST body is consumed. Track the response instead.
function responseSignal(res: ServerResponse): AbortSignal {
  const controller = new AbortController();
  if (res.destroyed) controller.abort();
  else res.once("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

export interface LocalCliApiDeps {
  bridge?: LocalCliBridge;
  env?: NodeJS.ProcessEnv;
  getUser?: (req: IncomingMessage) => User | undefined;
  loadWorkspaceContext?: (user: User, companyId?: string) => Promise<string>;
  persistRunReply?: (params: {
    req: IncomingMessage;
    user: User;
    chatId: string;
    automationId?: string;
    result: BotChatTurnResult;
  }) => Promise<void>;
}

export function createLocalCliApiMiddleware(deps: LocalCliApiDeps = {}): Connect.NextHandleFunction {
  const resolveBridge = () => deps.bridge ?? getLocalCliBridge();
  const resolveUser = deps.getUser ?? requestUser;
  const loadWorkspaceContext = deps.loadWorkspaceContext ?? defaultLoadWorkspaceContext;
  const persistRunReply = deps.persistRunReply ?? defaultPersistRunReply;

  return async (req, res, next) => {
    const rawUrl = req.url ?? "";
    if (!/^\/api\/local-bot-bridge(?:\/|\?|$)/.test(rawUrl)) return next();

    const reply = jsonReply(res, "private, no-store");
    try {
      const env = deps.env ?? process.env;
      assertLocalCliBridgeAllowed(req, env);

      const user = resolveUser(req);
      if (user && (user.id === openUser.id || user.role !== "admin")) throw new ApiError(403, "请使用本机管理员账号访问本机模型");
      if (!user) throw new ApiError(401, "请先登录");

      const { pathname, searchParams } = requestUrl(req);
      const subPath = pathname.slice(LOCAL_BRIDGE_PREFIX.length) || "/";
      const bridge = resolveBridge();

      if (req.method === "GET" && subPath === "/status") {
        const status = await bridge.getStatus();
        return reply(200, status);
      }

      if (req.method === "GET" && subPath === "/providers") {
        await bridge.getStatus();
        return reply(200, bridge.getProvidersState());
      }

      if (req.method === "DELETE") {
        checkOrigin(req, "请求来源无效");
        const delMatch = /^\/providers\/account\/([^/]+)$/.exec(subPath);
        if (!delMatch) throw new ApiError(404, "接口不存在");
        const accountId = decodeURIComponent(delMatch[1]);
        const providerParam = searchParams.get("provider") as BotProviderId | null;
        const state = bridge.deleteAccount(accountId, providerParam ?? undefined);
        return reply(200, state);
      }

      if (req.method !== "POST") {
        throw new ApiError(404, "接口不存在");
      }

      checkWrite(req);

      if (subPath === "/providers/refresh") {
        const body = (await readJson(req, 16_384, "请求过大", { empty: true, budget: bodyBudget })) as {
          provider?: BotProviderId;
        };
        const state = await bridge.refreshProviders(body?.provider ? { provider: body.provider } : undefined);
        return reply(200, state);
      }

      if (subPath === "/providers/account") {
        const body = (await readJson(req, 32_768, "请求过大", { budget: bodyBudget })) as Record<string, unknown>;
        const action = typeof body.action === "string" ? body.action : "save";
        let state;
        if (action === "select") {
          state = bridge.selectAccount(body.provider, String(body.accountId ?? ""));
        } else if (action === "pause") {
          state = bridge.togglePauseAccount(body.provider, String(body.accountId ?? ""), Boolean(body.paused));
        } else if (action === "rename") {
          state = bridge.renameAccount(body.provider, String(body.accountId ?? ""), String(body.label ?? ""));
        } else if (action === "reorder") {
          state = bridge.reorderAccounts(body.provider, Array.isArray(body.accountIds) ? (body.accountIds as string[]) : []);
        } else if (action === "config") {
          state = bridge.updateProviderConfig({
            provider: body.provider,
            site: body.site as "bigmodel" | "zai" | "cn" | "intl" | "custom" | undefined,
            baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
            defaultModelId: typeof body.defaultModelId === "string" ? body.defaultModelId : undefined,
          });
        } else if (action === "auto_switch") {
          state = bridge.setAutoSwitchEnabled(Boolean(body.enabled));
        } else {
          state = bridge.saveAccount(body as unknown as BotSaveProviderApiAccountInput);
        }
        return reply(200, state);
      }

      if (subPath === "/cancel") {
        const body = (await readJson(req, 8_192, "请求过大", { empty: true, budget: bodyBudget })) as {
          runId?: string;
        };
        if (typeof body?.runId !== "string" || !body.runId.trim()) throw new ApiError(400, "请选择要停止的任务");
        return reply(200, bridge.cancelRun(body.runId.trim(), user.id));
      }

      if (subPath === "/suggest") {
        const body = (await readJson(req, 262_144, "提交的数据过大", { budget: bodyBudget })) as BotChatSuggestInput;
        if (!body || typeof body !== "object" || typeof body.systemPrompt !== "string") {
          throw new ApiError(400, "缺少 systemPrompt");
        }
        const result = await bridge.runChatSuggest(body, { userId: user.id, signal: responseSignal(res) });
        return reply(200, result);
      }

      if (subPath === "/run") {
        const body = (await readJson(req, 262_144, "提交的数据过大", { budget: bodyBudget })) as BotChatTurnInput & {
          runId?: string;
          stream?: boolean;
          persistReply?: boolean;
          automationId?: string;
          companyId?: string;
          includeWorkspaceContext?: boolean;
        };
        if (!body || typeof body !== "object" || typeof body.prompt !== "string" || !body.prompt.trim()) {
          throw new ApiError(400, "请输入对话内容");
        }

        const wantSse =
          body.stream === true || String(req.headers.accept ?? "").toLowerCase().includes("text/event-stream");
        const workspaceContext =
          body.includeWorkspaceContext === false ? "" : await loadWorkspaceContext(user, body.companyId);

        const signal = responseSignal(res);

        const shouldPersist =
          body.persistReply === true ||
          (body.persistReply !== false && typeof body.chatId === "string" && uuidPattern.test(body.chatId));

        if (wantSse) {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
          res.setHeader("Cache-Control", "private, no-store");
          res.setHeader("Connection", "keep-alive");
          res.setHeader("X-Accel-Buffering", "no");

          const sendSse = (event: string, data: unknown) => {
            if (res.writableEnded || res.destroyed) return;
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          };

          const result = await bridge.runTurn(body, {
            userId: user.id,
            signal,
            workspaceContext,
            onEvent: (ev: BotChatTurnEvent) => sendSse("turn", ev),
          });

          if (shouldPersist && !signal.aborted) {
            await persistRunReply({
              req,
              user,
              chatId: body.chatId,
              automationId: body.automationId,
              result,
            }).catch(() => {});
          }

          sendSse("result", result);
          if (!res.writableEnded) res.end();
          return;
        }

        const result = await bridge.runTurn(body, {
          userId: user.id,
          signal,
          workspaceContext,
        });

        if (shouldPersist && !signal.aborted) {
          await persistRunReply({
            req,
            user,
            chatId: body.chatId,
            automationId: body.automationId,
            result,
          }).catch(() => {});
        }

        return reply(200, result);
      }

      throw new ApiError(404, "接口不存在");
    } catch (error) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (error instanceof LocalCliError) {
        return reply(error.status, { error: error.message, code: error.code });
      }
      if (error instanceof ApiError) {
        return reply(error.status, { error: error.message });
      }
      return reply(500, { error: "本机 CLI 桥接执行失败，请稍后重试" });
    }
  };
}

export const localCliApi = defineApi("local-cli-api", () => createLocalCliApiMiddleware());
