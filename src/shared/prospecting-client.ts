import type { BatchGenerateOutreachInput, BatchGenerateOutreachResult, BatchSendOutreachInput, BatchSendOutreachResult,
  ProspectAnalyticsSummary, ProspectMailbox, SendOutreachInput, SendOutreachResult, SyncRepliesInput, SyncRepliesResult,
  ContactEventInput, ConvertCrmInput, CrmDiffInput, DossierRunInput, EvidenceInput, FollowupAction,
  FollowupQueue, LeadDossier, LeadSummary, LeadUpdateInput, MarkSentInput, OutreachGate, OutreachReviewInput, ProspectContactLog,
  ProspectFollowup, ProspectOutreachDraft, SaveOutreachDraftInput,
  MapsEntry, MapsReviewInput, MarketResearchReport, ProspectBatch, ProspectConversion, ProspectCrmDiff, ProspectQuery,
  ProspectWorkspace, ResearchInput, RestoreAction } from '../prospect-types.ts';

export type { LeadDossier, LeadSummary, LeadUpdateInput, ProspectAddress, ProspectAddressKind, ProspectContact,
  ProspectMapsVerdict } from '../prospect-types.ts';

function internalOnly() {
  if (typeof location !== 'undefined' && /^\/share(?:\/|$)/i.test(location.pathname))
    throw new Error('当前页面无法访问主动获客');
}

function httpErrorMessage(status: number): string {
  if (status === 401) return '登录状态已失效，请重新登录';
  if (status === 403) return '当前无权执行此操作';
  if (status === 404) return '目标内容不存在或暂不可用（HTTP 404）';
  if (status === 409) return '内容刚刚有更新，请刷新后重试（HTTP 409）';
  if (status === 429) return '操作过于频繁，请稍后重试（HTTP 429）';
  if (status >= 500) return `服务暂不可用，请稍后重试（HTTP ${status}）`;
  return status > 0 ? `加载失败，请重试（HTTP ${status}）` : '加载失败，请重试';
}

async function parseJsonBody(response: Response): Promise<{ok: true; data: unknown} | {ok: false}> {
  const text = await response.text();
  if (!text.trim()) return {ok: false};
  try {
    return {ok: true, data: JSON.parse(text)};
  } catch {
    return {ok: false};
  }
}

function extractErrorMessage(parsed: {ok: true; data: unknown} | {ok: false}, status: number): string {
  if (parsed.ok && parsed.data && typeof parsed.data === 'object' && 'error' in parsed.data) {
    const err = (parsed.data as {error?: unknown}).error;
    if (typeof err === 'string' && err.trim()) return err.trim();
  }
  return httpErrorMessage(status);
}

export class ProspectingRequestError extends Error {
  readonly status: number;

  readonly gates?: OutreachGate[];

  constructor(status: number, message: string, gates?: OutreachGate[]) {
    super(message);
    this.name = 'ProspectingRequestError';
    this.status = status;
    this.gates = gates;
  }
}

export function isProspectingConflictError(error: unknown): boolean {
  if (error instanceof ProspectingRequestError) return error.status === 409;
  if (error && typeof error === 'object' && 'status' in error && (error as {status?: unknown}).status === 409) {
    return true;
  }
  return error instanceof Error && /HTTP 409|已变化|请重新预览|已转入 CRM/.test(error.message);
}

async function request<T>(path: string, body?: object, signal?: AbortSignal, method = body ? 'POST' : 'GET'): Promise<T> {
  internalOnly();
  const response = await fetch('/api/prospecting/' + path, {
    method, signal, cache: 'no-store', credentials: 'same-origin',
    headers: {'Content-Type': 'application/json', 'X-Prospecting-View': 'internal'},
    body: JSON.stringify(body),
  });
  const parsed = await parseJsonBody(response);
  internalOnly();
  if (!response.ok) {
    const gates = parsed.ok && parsed.data && typeof parsed.data === 'object' && 'gates' in parsed.data
      && Array.isArray(parsed.data.gates) ? parsed.data.gates : undefined;
    throw new ProspectingRequestError(response.status,extractErrorMessage(parsed,response.status),gates);
  }
  if (!parsed.ok) throw new Error('返回数据格式异常，请稍后重试');
  return parsed.data as T;
}

const batchPath = (id: string) => 'batches/' + encodeURIComponent(id);
const hitPath = (id: string, hitId: string) => batchPath(id) + '/hits/' + encodeURIComponent(hitId);
const leadPath = (id: string) => 'leads/' + encodeURIComponent(id);
const evidencePath = (id: string, evidenceId: string) => leadPath(id) + '/evidences/' + encodeURIComponent(evidenceId);

export const prospectingClient = {
  getMailbox: (signal?: AbortSignal) => request<ProspectMailbox | null>('mailbox',undefined,signal),
  batchGenerateOutreachDrafts: (input: BatchGenerateOutreachInput) =>
    request<BatchGenerateOutreachResult>('outreach/batch-generate',input),
  sendOutreachDraft: (input: SendOutreachInput) =>
    request<SendOutreachResult>('outreach/' + encodeURIComponent(input.draftId) + '/send',input),
  batchSendOutreachDrafts: (input: BatchSendOutreachInput) =>
    request<BatchSendOutreachResult>('outreach/batch-send',input),
  getProspectAnalytics: (signal?: AbortSignal) => request<ProspectAnalyticsSummary>('analytics',undefined,signal),
  syncProspectReplies: (input: SyncRepliesInput) => request<SyncRepliesResult>('analytics/sync-replies',input),
  listOutreachDrafts: (signal?: AbortSignal) => request<ProspectOutreachDraft[]>('outreach',undefined,signal),
  getLeadOutreach: (id: string, signal?: AbortSignal) =>
    request<ProspectOutreachDraft | null>(leadPath(id) + '/outreach',undefined,signal),
  saveOutreachDraft: (id: string, input: SaveOutreachDraftInput = {}) =>
    request<ProspectOutreachDraft>(leadPath(id) + '/outreach/draft',input),
  finalizeOutreachDraft: (id: string, input: OutreachReviewInput = {}) =>
    request<ProspectOutreachDraft>('outreach/' + encodeURIComponent(id) + '/finalize',input),
  markOutreachSent: (id: string, input: MarkSentInput) =>
    request<ProspectContactLog>('outreach/' + encodeURIComponent(id) + '/mark-sent',input),
  listFollowups: (signal?: AbortSignal) => request<FollowupQueue>('followups',undefined,signal),
  recordContactEvent: (id: string, input: ContactEventInput) =>
    request<ProspectContactLog>(leadPath(id) + '/contact-events',input),
  resolveFollowup: (id: string, action: FollowupAction) =>
    request<ProspectFollowup>('followups/' + encodeURIComponent(id) + '/resolve',{action}),
  listLeads: (signal?: AbortSignal) => request<LeadSummary[]>('leads',undefined,signal),
  updateLead: (id: string, input: LeadUpdateInput) =>
    request<LeadDossier>(leadPath(id),input,undefined,'PATCH'),
  enrichLead: (id: string, signal?: AbortSignal) =>
    request<LeadDossier>(leadPath(id) + '/enrich',{},signal),
  getDossier: (id: string, signal?: AbortSignal) => request<LeadDossier>(leadPath(id) + '/dossier',undefined,signal),
  runDossier: (id: string, input: DossierRunInput = {}, signal?: AbortSignal) =>
    request<LeadDossier>(leadPath(id) + '/dossier/run',input,signal),
  addEvidence: (id: string, input: EvidenceInput) => request<LeadDossier>(leadPath(id) + '/evidences',input),
  revokeEvidence: (id: string, evidenceId: string, reason?: string) =>
    request<LeadDossier>(evidencePath(id,evidenceId) + '/revoke',{reason}),
  restoreEvidence: (id: string, evidenceId: string) =>
    request<LeadDossier>(evidencePath(id,evidenceId) + '/restore',{}),
  previewCrmDiff: (id: string, input: CrmDiffInput = {}, signal?: AbortSignal) =>
    request<ProspectCrmDiff>(leadPath(id) + '/crm-diff',input,signal),
  convertToCrm: (id: string, input: ConvertCrmInput) => request<ProspectConversion>(leadPath(id) + '/convert-crm',input),
  workspace: (signal?: AbortSignal) => request<ProspectWorkspace>('workspace',undefined,signal),
  createReport: (input: ResearchInput, signal?: AbortSignal) => request<MarketResearchReport>('reports',input,signal),
  selectHs: (id: string, code: string, hsVersion: number) =>
    request<MarketResearchReport>('reports/' + encodeURIComponent(id) + '/hs',{code,hsVersion},undefined,'PATCH'),
  createBatch: (input: ProspectQuery, signal?: AbortSignal) => request<ProspectBatch>('batches',input,signal),
  batch: (id: string, signal?: AbortSignal) => request<ProspectBatch>(batchPath(id),undefined,signal),
  addMapsEntry: (id: string, entry: MapsEntry) => request<ProspectBatch>(batchPath(id) + '/maps',entry),
  reviewMaps: (id: string, hitId: string, review: MapsReviewInput) =>
    request<ProspectBatch>(hitPath(id,hitId) + '/maps',review),
  changeExclusion: (id: string, hitId: string, action: RestoreAction) =>
    request<ProspectBatch>(hitPath(id,hitId) + '/' + action,{}),
};
