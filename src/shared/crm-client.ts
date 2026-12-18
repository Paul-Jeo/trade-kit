import type {
  CrmActionReceipt, CrmActionRequest, CrmEvent, CrmOpportunity, CrmOpportunityStage,
  CrmProfile, CrmQueryFilter, CrmSnapshotSummary, CrmTagDefinition, CrmTagLink, CrmThreadSignal,
} from "../crm-domain.ts";

export type CrmVersions = CrmActionRequest["expectedVersions"];
export type CrmCustomerSignals = {
  mustReply: boolean;
  mustReplyThreadCount: number;
  pendingThreads: (Pick<CrmThreadSignal, "platform" | "accountId" | "threadId"> & { inboundMessageId: string })[];
  lastInboundAt: string | null;
  silentDays: number | null;
  dueFollowup: boolean;
};
export type CrmSnapshot = {
  profiles: (CrmProfile & { name: string; disabled: boolean })[];
  opportunities: CrmOpportunity[];
  catalog: CrmTagDefinition[];
  tagLinks: CrmTagLink[];
  signalsByCustomer: Record<string, CrmCustomerSignals>;
  orderHintsByCustomer: Record<string, CrmOpportunityStage | null>;
  summary: CrmSnapshotSummary;
  versions: Required<CrmVersions>;
  migrated: boolean;
};
export type CrmTimeline = { events: CrmEvent[]; nextCursor: string | null };
export type CrmMigrationResult = {
  dryRun: boolean; version: string;
  summary: Record<"customers" | "active" | "archived" | "disabled" | "opportunities" | "logs" | "linkedLogs" |
    "unlinkedLogs" | "anomalies", number>;
  anomalies: { code: string; entityId: string; message: string; raw: unknown }[];
};

export class CrmRequestError extends Error {
  status: number;
  versions?: CrmVersions;
  constructor(status: number, message: string, versions?: CrmVersions) {
    super(message);
    this.status = status;
    this.versions = versions;
  }
}

async function request<T>(path: string, signal?: AbortSignal, body?: unknown): Promise<T> {
  const response = await fetch("/api/crm" + path, body === undefined ? { signal } : {
    signal, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (response.status === 401) window.dispatchEvent(new Event("trade-kit-session-expired"));
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new CrmRequestError(response.status, error.error || "CRM 请求失败，请稍后重试", error.versions);
  }
  return response.json();
}

export function fetchCrmSnapshot(filter: CrmQueryFilter = {}, signal?: AbortSignal) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (Array.isArray(value)) value.forEach(id => params.append(key, id));
    else if (value !== undefined) params.set(key, String(value));
  }
  return request<CrmSnapshot>("/snapshot?" + params, signal);
}

export function fetchCustomerTimeline(customerId: string, page: { limit?: number; cursor?: string } = {}, signal?: AbortSignal) {
  const params = new URLSearchParams();
  if (page.limit !== undefined) params.set("limit", String(page.limit));
  if (page.cursor !== undefined) params.set("cursor", page.cursor);
  return request<CrmTimeline>("/customers/" + encodeURIComponent(customerId) + "/timeline?" + params, signal);
}

export function fetchCrmEvents(
  query: { limit?: number; cursor?: string; kind?: CrmEvent["kind"]; customerId?: string } = {},
  signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.cursor !== undefined) params.set("cursor", query.cursor);
  if (query.kind !== undefined) params.set("kind", query.kind);
  if (query.customerId !== undefined) params.set("customerId", query.customerId);
  return request<CrmTimeline>("/events?" + params, signal);
}

export function executeCrmActions(actions: CrmActionRequest, customerId?: string, signal?: AbortSignal) {
  return request<CrmActionReceipt>(customerId ? "/customers/" + encodeURIComponent(customerId) + "/actions" : "/actions",
    signal, actions);
}

export function runCrmMigration(options: { dryRun: boolean }, signal?: AbortSignal) {
  return request<CrmMigrationResult>("/migrate", signal, options);
}
