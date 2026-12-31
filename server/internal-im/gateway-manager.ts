import {
  buildRedactedDigestSummary,
  type InternalImRuntimeStatus,
} from "../../src/internal-im-domain.ts";
import {openAccess} from "../auth.ts";
import {workspaceId as defaultWorkspaceId} from "../store.ts";
import {
  collectForbiddenAssetRefs,
  collectWorkspaceDigestMetrics,
  findMemberBinding,
  loadAllInternalImCompanyChannels,
  redeemMemberBindCode,
  type InternalImStoredChannel,
} from "./store.ts";
import {WeComOpenWsClient} from "./wecom-openws.ts";

interface ManagedClient {
  fingerprint: string;
  client: WeComOpenWsClient;
}

const clients = new Map<string, ManagedClient>();

function channelKey(workspaceId: string, companyId: string, channelId: string): string {
  return `${workspaceId}:${companyId}:${channelId}`;
}

function clientFingerprint(ch: InternalImStoredChannel, endpoint: string): string {
  return `${ch.botId ?? ""}:${ch.signingSecret ?? ""}:${ch.targetChatId ?? ""}:${endpoint}`;
}

export function stopAllInternalImGateways(): void {
  for (const managed of clients.values()) {
    managed.client.stop();
  }
  clients.clear();
}

export function reconcileInternalImGateways(
  workspaceId: string,
  companyId: string,
  channels: readonly InternalImStoredChannel[],
  companyName = "",
): void {
  if (openAccess()) {
    stopAllInternalImGateways();
    return;
  }

  const prefix = `${workspaceId}:${companyId}:`;
  const desired = new Map<string, InternalImStoredChannel>();
  for (const ch of channels) {
    if (ch.enabled && ch.mode === "wecom_openws" && ch.provider === "wecom" && ch.botId && ch.signingSecret) {
      desired.set(channelKey(workspaceId, companyId, ch.id), ch);
    }
  }

  // Stop removed or disabled clients for this company scope
  for (const [key, managed] of clients.entries()) {
    if (key.startsWith(prefix) && !desired.has(key)) {
      managed.client.stop();
      clients.delete(key);
    }
  }

  if (process.env.VELA_INTERNAL_IM_DISABLE_LIVE_WS === "1") {
    return;
  }

  const endpoint = process.env.VELA_WECOM_OPENWS_URL?.trim() || undefined;
  for (const [key, ch] of desired.entries()) {
    const fp = clientFingerprint(ch, endpoint ?? "");
    const existing = clients.get(key);
    if (existing && existing.fingerprint === fp) continue;
    if (existing) {
      existing.client.stop();
      clients.delete(key);
    }
    const client = new WeComOpenWsClient({
      id: ch.id,
      botId: ch.botId!,
      secret: ch.signingSecret!,
      targetChatId: ch.targetChatId,
      endpointUrl: endpoint,
      forbiddenRefsProvider: () => collectForbiddenAssetRefs(companyId),
      onVerifyBindCode: (code, extId) => redeemMemberBindCode(code, extId, "wecom"),
      onLookupBinding: extId => findMemberBinding(extId, "wecom"),
      onGroupQuery: async ({binding, isGroup}) => {
        const {metrics, forbiddenRefs} = await collectWorkspaceDigestMetrics(companyId, {
          ownerMemberId: isGroup ? undefined : binding.userId,
        });
        const digest = buildRedactedDigestSummary(metrics, {
          isPrivateAdminSession: !isGroup && binding.role === "admin",
          companyName,
          forbiddenRefs,
        });
        return digest.markdown;
      },
    });
    clients.set(key, {fingerprint: fp, client});
    client.start();
  }
}

export async function bootInternalImGateways(): Promise<number> {
  if (openAccess() || process.env.VELA_INTERNAL_IM_DISABLE_LIVE_WS === "1") {
    if (openAccess()) stopAllInternalImGateways();
    return 0;
  }
  try {
    const groups = await loadAllInternalImCompanyChannels();
    for (const group of groups) {
      reconcileInternalImGateways(defaultWorkspaceId, group.companyId, group.channels, group.companyName);
    }
    return clients.size;
  } catch {
    return 0;
  }
}

export function getManagedOpenWsClient(
  workspaceId: string,
  companyId: string,
  channelId: string,
): WeComOpenWsClient | null {
  return clients.get(channelKey(workspaceId, companyId, channelId))?.client ?? null;
}

export function getChannelRuntimeStatus(
  workspaceId: string,
  companyId: string,
  channel: Pick<InternalImStoredChannel, "id" | "mode" | "enabled">,
): InternalImRuntimeStatus {
  if (!channel.enabled) return "disabled";
  if (channel.mode === "webhook") return "webhook_ready";
  const managed = clients.get(channelKey(workspaceId, companyId, channel.id));
  return managed ? managed.client.getStatus() : "disconnected";
}
