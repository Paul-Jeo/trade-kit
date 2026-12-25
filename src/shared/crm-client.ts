import type {
  CrmActionReceipt, CrmActionRequest, CrmActiveTier, CrmAiSuggestion, CrmEvent, CrmEvidenceRef,
  CrmFilingRequest, CrmFilingResponse, CrmOpportunity, CrmOpportunityStage,
  CrmProfile, CrmQueryFilter, CrmSnapshotSummary, CrmTagDefinition, CrmTagLink, CrmThreadSignal,
} from "../crm-domain.ts";

export type CrmVersions = CrmActionRequest["expectedVersions"];
export type CrmAttachmentRef = Pick<CrmThreadSignal, "platform" | "accountId" | "threadId"> & {
  kind: "attachment"; mediaId: string; messageId?: string;
};
export type CrmChatEvidence = Extract<CrmEvidenceRef, { kind: "message" }> | CrmAttachmentRef;
type EventCommand = Extract<CrmActionRequest["commands"][number], { kind: "record_event" }>;
export type CrmClientActionRequest = Omit<CrmActionRequest, "commands"> & {
  commands: (CrmActionRequest["commands"][number] | {
    kind: "record_event";
    event: Omit<EventCommand["event"], "evidenceRefs"> & { evidenceRefs: (CrmEvidenceRef | CrmAttachmentRef)[] };
  })[];
};
export type CrmExtractionSuggestion = Omit<CrmAiSuggestion, "evidenceRefs"> & {
  accountId: string;
  evidenceRefs: CrmChatEvidence[];
  payload: { reason: string; quote: string; location: string; tagLabel: string; dimension: CrmTagDefinition["dimension"] };
};
export type CrmDocument = {
  mediaId: string; messageId: string; threadId: string; accountId: string;
  filename: string; detectedMime: string; sizeBytes: number;
  status: "parsed" | "metadata_only" | "oversized" | "encrypted" | "unsupported" | "failed" | "unparsed";
  metadata: Record<string, string | number>; uncoveredReason: string | null;
};
export type CrmProfileHints = Pick<CrmProfile, "needs" | "cityPort" | "cycle" | "nextAction" | "nextFollowup">;
export type CrmFollowupDraft = {
  summary: string; detail: string;
  evidenceRefs: CrmChatEvidence[];
  evidenceExcerpts: { quote: string; location: string }[];
};
export type CrmExtractionJob = {
  jobId: string; accountId: string; threadId: string; customerId: string; bindingGeneration: string; evidenceVersion: string;
  profileHints: CrmProfileHints; stageHint: CrmOpportunityStage | null; tierHint?: CrmActiveTier | null; customerNameHint?: string | null;
  followupDraft: CrmFollowupDraft | null;
  uncoveredScope: string[];
};
export type CrmCustomerSuggestions = {
  customerId: string; suggestions: CrmExtractionSuggestion[]; latestJob: CrmExtractionJob | null; documents: CrmDocument[];
};
export type CrmExtractionResult = CrmExtractionJob & Pick<CrmCustomerSuggestions, "suggestions" | "documents"> & {
  upToDate: boolean;
};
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

export function executeCrmActions(actions: CrmClientActionRequest, customerId?: string, signal?: AbortSignal) {
  return request<CrmActionReceipt>(customerId ? "/customers/" + encodeURIComponent(customerId) + "/actions" : "/actions",
    signal, actions);
}

export function runCrmMigration(options: { dryRun: boolean }, signal?: AbortSignal) {
  return request<CrmMigrationResult>("/migrate", signal, options);
}

export function extractThreadCrm(threadId: string, options: { force?: boolean } = {}, signal?: AbortSignal) {
  return request<CrmExtractionResult>("/threads/" + encodeURIComponent(threadId) + "/extract", signal, options);
}

export function runCrmFiling(input: CrmFilingRequest, signal?: AbortSignal) {
  return request<CrmFilingResponse>("/filing", signal, input);
}

export function fetchCustomerSuggestions(customerId: string, options: { threadId?: string } = {}, signal?: AbortSignal) {
  const query = options.threadId ? "?threadId=" + encodeURIComponent(options.threadId) : "";
  return request<CrmCustomerSuggestions>("/customers/" + encodeURIComponent(customerId) + "/suggestions" + query, signal);
}
