import type {IncomingMessage, ServerResponse} from "node:http";
import {
  INTERNAL_IM_PROVIDERS,
  buildRedactedDigestSummary,
  type InternalImDeliveryRecord,
  type InternalImProvider,
  type InternalImRuntimeStatus,
  type InternalImSettingsResponse,
} from "../../src/internal-im-domain.ts";
import {ApiError} from "../api-error.ts";
import {jsonReply, readJson} from "../api-plugin.ts";
import {checkWrite, openAccess, perMinute, requestUser} from "../auth.ts";
import {workspaceId} from "../store.ts";
import {
  getChannelRuntimeStatus,
  getManagedOpenWsClient,
  reconcileInternalImGateways,
  stopAllInternalImGateways,
} from "./gateway-manager.ts";
import {
  collectForbiddenAssetRefs,
  collectWorkspaceDigestMetrics,
  createMemberBindCode,
  loadInternalImState,
  recordChannelDelivery,
  revokeMemberBinding,
  saveInternalImChannels,
} from "./store.ts";
import {sendInternalImWebhook} from "./webhooks.ts";

const ROUTE_BASE = "/api/settings/internal-channels";

let digestRateLimit = perMinute(6, "晨报推送过于频繁，请一分钟后再试");

export function resetDigestRateLimiter(): void {
  digestRateLimit = perMinute(6, "晨报推送过于频繁，请一分钟后再试");
}

export function isInternalChannelsPath(pathname: string): boolean {
  return pathname === ROUTE_BASE || pathname.startsWith(`${ROUTE_BASE}/`);
}

function buildRuntimeMap(
  companyId: string,
  channels: ReadonlyArray<{id: string; mode: "webhook" | "wecom_openws"; enabled: boolean}>,
): Record<string, InternalImRuntimeStatus> {
  const map: Record<string, InternalImRuntimeStatus> = {};
  for (const ch of channels) {
    map[ch.id] = getChannelRuntimeStatus(workspaceId, companyId, ch);
  }
  return map;
}

function parseProviderParam(raw: string | null | undefined): InternalImProvider {
  if (!raw) return "wecom";
  const matched = INTERNAL_IM_PROVIDERS.find(p => p === raw.trim());
  if (!matched) throw new ApiError(400, "不支持的内部协同平台");
  return matched;
}

export async function handleInternalChannelsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  const reply = jsonReply(res);

  // Strict openAccess isolation: fail closed and never start background WebSockets.
  if (openAccess()) {
    stopAllInternalImGateways();
    return reply(403, {error: "开放访问模式下已禁用内部协同通道"});
  }

  const user = requestUser(req);
  if (!user) {
    return reply(401, {error: "请先登录"});
  }

  const subPath = url.pathname.slice(ROUTE_BASE.length);
  const queryCompanyId = url.searchParams.get("companyId");
  const isAdmin = user.role === "admin";

  try {
    // GET /api/settings/internal-channels
    if (subPath === "" && req.method === "GET") {
      // Only admins receive webhookUrl/botId/targetChatId; non-admin members receive redacted metadata only.
      const loaded = await loadInternalImState(queryCompanyId, {includeCredentials: isAdmin});
      const visibleBindings = isAdmin
        ? loaded.bindings
        : loaded.bindings.filter(b => b.userId === user.id);
      const activeBindCode = loaded.bindCodes.find(b => b.userId === user.id) ?? null;
      const payload: InternalImSettingsResponse = {
        companyId: loaded.companyId,
        channels: loaded.publicChannels,
        bindings: visibleBindings,
        activeBindCode,
        runtimeByChannelId: buildRuntimeMap(loaded.companyId, loaded.channels),
        canManage: isAdmin,
      };
      return reply(200, payload);
    }

    // PUT /api/settings/internal-channels (Admin RBAC required)
    if (subPath === "" && req.method === "PUT") {
      checkWrite(req, "不允许跨站修改内部协同配置");
      if (!isAdmin) {
        throw new ApiError(403, "只有管理员可以维护内部协同通道");
      }
      const body = await readJson(req, 128 * 1024, "请求体过大");
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new ApiError(400, "通道保存格式错误");
      }
      const bodyObj = body as Record<string, unknown>;
      const targetCompanyId = typeof bodyObj.companyId === "string" ? bodyObj.companyId : queryCompanyId;
      const saved = await saveInternalImChannels(targetCompanyId, bodyObj.channels);
      reconcileInternalImGateways(workspaceId, saved.companyId, saved.channels, saved.companyName);
      const loaded = await loadInternalImState(saved.companyId, {includeCredentials: true});
      return reply(200, {
        companyId: saved.companyId,
        channels: loaded.publicChannels,
        bindings: loaded.bindings,
        activeBindCode: loaded.bindCodes.find(b => b.userId === user.id) ?? null,
        runtimeByChannelId: buildRuntimeMap(saved.companyId, saved.channels),
        canManage: true,
      } satisfies InternalImSettingsResponse);
    }

    // POST /api/settings/internal-channels/:id/test (Admin RBAC required)
    const testMatch = subPath.match(/^\/([^/]+)\/test$/);
    if (testMatch && req.method === "POST") {
      checkWrite(req, "不允许跨站执行连通自检");
      if (!isAdmin) {
        throw new ApiError(403, "只有管理员可以执行通道连通自检");
      }
      const body = await readJson(req, 16 * 1024, "请求体过大", {empty: true});
      const bodyCompanyId =
        body && typeof body === "object" && !Array.isArray(body) && typeof (body as Record<string, unknown>).companyId === "string"
          ? ((body as Record<string, unknown>).companyId as string)
          : queryCompanyId;
      const channelId = decodeURIComponent(testMatch[1]);
      const loaded = await loadInternalImState(bodyCompanyId, {includeCredentials: true});
      const channel = loaded.channels.find(ch => ch.id === channelId);
      if (!channel) {
        throw new ApiError(404, "未找到该内部协同通道");
      }

      const nowIso = new Date().toISOString();
      const forbiddenRefs = await collectForbiddenAssetRefs(loaded.companyId);
      let delivery: InternalImDeliveryRecord;
      if (channel.mode === "webhook") {
        const result = await sendInternalImWebhook(channel, {
          title: `Vela 内部协同连通自检 · ${channel.name}`,
          body: `通道「${channel.name}」配置有效，已开启多人群脱敏保护。`,
          kind: "markdown",
          isPrivateAdminSession: false,
          forbiddenRefs,
          details: [
            {key: "公司", value: loaded.companyName || loaded.companyId},
            {key: "触发人", value: user.name},
          ],
        });
        delivery = {
          status: result.ok ? "ok" : "error",
          at: nowIso,
          message: result.detail,
        };
      } else {
        const client = getManagedOpenWsClient(workspaceId, loaded.companyId, channel.id);
        const runtime = getChannelRuntimeStatus(workspaceId, loaded.companyId, channel);
        if (client && runtime === "connected") {
          const result = await client.send({
            title: `Vela 智能机器人连通自检 · ${channel.name}`,
            body: `免公网长连接在线，可接收私聊绑定与群内协作指令。`,
            isPrivateAdminSession: false,
            forbiddenRefs,
          });
          delivery = {
            status: result.ok ? "ok" : "error",
            at: nowIso,
            message: result.detail,
          };
        } else {
          const authErr = client?.getLastError();
          delivery = {
            status: "error",
            at: nowIso,
            message: authErr || (channel.enabled ? "智能机器人长连接尚未在线，请检查 BotID 与 Secret" : "通道处于停用状态"),
          };
        }
      }

      await recordChannelDelivery(channel.id, delivery);
      return reply(200, {
        ok: delivery.status === "ok",
        delivery,
        runtimeStatus: getChannelRuntimeStatus(workspaceId, loaded.companyId, channel),
      });
    }

    // POST /api/settings/internal-channels/digest (Admin RBAC + rate limit)
    if (subPath === "/digest" && req.method === "POST") {
      checkWrite(req, "不允许跨站推送协同晨报");
      if (!isAdmin) {
        throw new ApiError(403, "只有管理员可以手动推送协同晨报");
      }
      digestRateLimit(`${workspaceId}:${user.id}`);
      const body = await readJson(req, 16 * 1024, "请求体过大", {empty: true});
      const bodyCompanyId =
        body && typeof body === "object" && !Array.isArray(body) && typeof (body as Record<string, unknown>).companyId === "string"
          ? ((body as Record<string, unknown>).companyId as string)
          : queryCompanyId;
      const loaded = await loadInternalImState(bodyCompanyId, {includeCredentials: true});
      const targets = loaded.channels.filter(
        ch => ch.enabled && ch.triggers.includes("morning_digest"),
      );
      const {metrics, forbiddenRefs} = await collectWorkspaceDigestMetrics(loaded.companyId, {
        ownerMemberId: user.id,
      });
      const digest = buildRedactedDigestSummary(metrics, {
        isPrivateAdminSession: false,
        companyName: loaded.companyName,
        forbiddenRefs,
      });

      if (!targets.length) {
        return reply(200, {
          ok: false,
          dispatched: 0,
          failed: 0,
          digest,
          results: [],
          message: "当前没有启用「每日协同晨报」的内部通道",
        });
      }

      const nowIso = new Date().toISOString();
      const results: Array<{channelId: string; name: string; ok: boolean; detail: string}> = [];
      let dispatched = 0;
      let failed = 0;

      for (const channel of targets) {
        let sendResult: {ok: boolean; detail: string};
        if (channel.mode === "webhook") {
          sendResult = await sendInternalImWebhook(channel, {
            title: digest.title,
            body: digest.markdown,
            kind: "markdown",
            isPrivateAdminSession: false,
            forbiddenRefs,
          });
        } else {
          const client = getManagedOpenWsClient(workspaceId, loaded.companyId, channel.id);
          sendResult = client
            ? await client.send({
                title: digest.title,
                body: digest.markdown,
                isPrivateAdminSession: false,
                forbiddenRefs,
              })
            : {ok: false, detail: "智能机器人长连接未在线"};
        }
        const delivery: InternalImDeliveryRecord = {
          status: sendResult.ok ? "ok" : "error",
          at: nowIso,
          message: sendResult.detail,
        };
        await recordChannelDelivery(channel.id, delivery);
        if (sendResult.ok) dispatched++;
        else failed++;
        results.push({
          channelId: channel.id,
          name: channel.name,
          ok: sendResult.ok,
          detail: sendResult.detail,
        });
      }

      return reply(200, {
        ok: dispatched > 0 && failed === 0,
        dispatched,
        failed,
        digest,
        results,
      });
    }

    // POST /api/settings/internal-channels/bind-code (Authenticated user)
    if (subPath === "/bind-code" && req.method === "POST") {
      checkWrite(req, "不允许跨站生成绑定码");
      await readJson(req, 4096, "请求体过大", {empty: true});
      const bindCode = await createMemberBindCode({
        id: user.id,
        name: user.name,
        role: user.role,
      });
      return reply(200, {bindCode});
    }

    // DELETE /api/settings/internal-channels/bindings/:provider/:externalUserId
    // or DELETE /api/settings/internal-channels/bindings/:externalUserId?provider=...
    const revokeScopedMatch = subPath.match(/^\/bindings\/([^/]+)\/([^/]+)$/);
    const revokeMatch = subPath.match(/^\/bindings\/([^/]+)$/);
    if ((revokeScopedMatch || revokeMatch) && req.method === "DELETE") {
      checkWrite(req, "不允许跨站解除成员绑定");
      await readJson(req, 4096, "请求体过大", {empty: true});
      const provider = revokeScopedMatch
        ? parseProviderParam(decodeURIComponent(revokeScopedMatch[1]))
        : parseProviderParam(url.searchParams.get("provider"));
      const externalUserId = decodeURIComponent(
        revokeScopedMatch ? revokeScopedMatch[2] : revokeMatch![1],
      );
      const remaining = await revokeMemberBinding(
        externalUserId,
        {id: user.id, role: user.role},
        provider,
      );
      const visible = isAdmin ? remaining : remaining.filter(b => b.userId === user.id);
      return reply(200, {ok: true, bindings: visible});
    }

    if (
      subPath === "" ||
      subPath === "/digest" ||
      subPath === "/bind-code" ||
      testMatch ||
      revokeScopedMatch ||
      revokeMatch
    ) {
      return reply(405, {error: "不支持的请求"});
    }
    return reply(404, {error: "接口不存在"});
  } catch (error) {
    if (req.aborted || res.destroyed) return;
    if (error instanceof ApiError && "retryAfterSec" in error) {
      res.setHeader("Retry-After", String((error as {retryAfterSec: number}).retryAfterSec));
    }
    reply(error instanceof ApiError ? error.status : 503, {
      error: error instanceof ApiError ? error.message : "内部协同服务暂时不可用，请稍后重试",
    });
  }
}
