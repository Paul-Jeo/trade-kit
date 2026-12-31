import type {IncomingMessage, ServerResponse} from "node:http";
import {
  buildRedactedDigestSummary,
  type InternalImDeliveryRecord,
  type InternalImRuntimeStatus,
  type InternalImSettingsResponse,
} from "../../src/internal-im-domain.ts";
import {ApiError} from "../api-error.ts";
import {jsonReply, readJson} from "../api-plugin.ts";
import {checkWrite, openAccess, requestUser} from "../auth.ts";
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

  try {
    // GET /api/settings/internal-channels
    if (subPath === "" && req.method === "GET") {
      const loaded = await loadInternalImState(queryCompanyId);
      const visibleBindings = user.role === "admin"
        ? loaded.bindings
        : loaded.bindings.filter(b => b.userId === user.id);
      const activeBindCode = loaded.bindCodes.find(b => b.userId === user.id) ?? null;
      const payload: InternalImSettingsResponse = {
        companyId: loaded.companyId,
        channels: loaded.publicChannels,
        bindings: visibleBindings,
        activeBindCode,
        runtimeByChannelId: buildRuntimeMap(loaded.companyId, loaded.channels),
        canManage: user.role === "admin",
      };
      return reply(200, payload);
    }

    // PUT /api/settings/internal-channels (Admin RBAC required)
    if (subPath === "" && req.method === "PUT") {
      checkWrite(req, "不允许跨站修改内部协同配置");
      if (user.role !== "admin") {
        throw new ApiError(403, "只有管理员可以维护内部协同通道");
      }
      const body = await readJson(req, 128 * 1024, "请求体过大");
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new ApiError(400, "通道保存格式错误");
      }
      const bodyObj = body as Record<string, unknown>;
      const targetCompanyId = typeof bodyObj.companyId === "string" ? bodyObj.companyId : queryCompanyId;
      const saved = await saveInternalImChannels(targetCompanyId, bodyObj.channels);
      reconcileInternalImGateways(workspaceId, saved.companyId, saved.channels);
      const loaded = await loadInternalImState(saved.companyId);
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
      if (user.role !== "admin") {
        throw new ApiError(403, "只有管理员可以执行通道连通自检");
      }
      const body = await readJson(req, 16 * 1024, "请求体过大", {empty: true});
      const bodyCompanyId =
        body && typeof body === "object" && !Array.isArray(body) && typeof (body as Record<string, unknown>).companyId === "string"
          ? ((body as Record<string, unknown>).companyId as string)
          : queryCompanyId;
      const channelId = decodeURIComponent(testMatch[1]);
      const loaded = await loadInternalImState(bodyCompanyId);
      const channel = loaded.channels.find(ch => ch.id === channelId);
      if (!channel) {
        throw new ApiError(404, "未找到该内部协同通道");
      }

      const nowIso = new Date().toISOString();
      const forbiddenRefs = await collectForbiddenAssetRefs();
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
          delivery = {
            status: "error",
            at: nowIso,
            message: channel.enabled ? "智能机器人长连接尚未在线，请检查 BotID 与 Secret" : "通道处于停用状态",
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

    // POST /api/settings/internal-channels/digest (Authenticated user)
    if (subPath === "/digest" && req.method === "POST") {
      checkWrite(req, "不允许跨站推送协同晨报");
      const body = await readJson(req, 16 * 1024, "请求体过大", {empty: true});
      const bodyCompanyId =
        body && typeof body === "object" && !Array.isArray(body) && typeof (body as Record<string, unknown>).companyId === "string"
          ? ((body as Record<string, unknown>).companyId as string)
          : queryCompanyId;
      const loaded = await loadInternalImState(bodyCompanyId);
      const targets = loaded.channels.filter(
        ch => ch.enabled && ch.triggers.includes("morning_digest"),
      );
      const {metrics, forbiddenRefs} = await collectWorkspaceDigestMetrics();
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

    // DELETE /api/settings/internal-channels/bindings/:externalUserId
    const revokeMatch = subPath.match(/^\/bindings\/([^/]+)$/);
    if (revokeMatch && req.method === "DELETE") {
      checkWrite(req, "不允许跨站解除成员绑定");
      await readJson(req, 4096, "请求体过大", {empty: true});
      const externalUserId = decodeURIComponent(revokeMatch[1]);
      const remaining = await revokeMemberBinding(externalUserId, {
        id: user.id,
        role: user.role,
      });
      const visible = user.role === "admin" ? remaining : remaining.filter(b => b.userId === user.id);
      return reply(200, {ok: true, bindings: visible});
    }

    if (subPath === "" || subPath === "/digest" || subPath === "/bind-code" || testMatch || revokeMatch) {
      return reply(405, {error: "不支持的请求"});
    }
    return reply(404, {error: "接口不存在"});
  } catch (error) {
    if (req.aborted || res.destroyed) return;
    reply(error instanceof ApiError ? error.status : 503, {
      error: error instanceof ApiError ? error.message : "内部协同服务暂时不可用，请稍后重试",
    });
  }
}
