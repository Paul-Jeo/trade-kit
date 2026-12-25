import type { ConvertCrmInput, CrmDiffInput, DossierRunInput, EvidenceInput, LeadDossier, LeadSummary,
  MapsEntry, MapsReviewInput, MarketResearchReport, ProspectBatch, ProspectConversion, ProspectCrmDiff, ProspectQuery,
  ProspectWorkspace, ResearchInput, RestoreAction } from '../prospect-types.ts';
import { isClientModeActive } from './presentation-state.ts';

function internalOnly() {
  if (isClientModeActive() || (typeof location !== 'undefined' && /^\/share(?:\/|$)/i.test(location.pathname)))
    throw new Error('当前模式无法访问主动获客');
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

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ProspectingRequestError';
    this.status = status;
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
  if (!response.ok) throw new ProspectingRequestError(response.status, extractErrorMessage(parsed, response.status));
  if (!parsed.ok) throw new Error('返回数据格式异常，请稍后重试');
  return parsed.data as T;
}

const batchPath = (id: string) => 'batches/' + encodeURIComponent(id);
const hitPath = (id: string, hitId: string) => batchPath(id) + '/hits/' + encodeURIComponent(hitId);
const leadPath = (id: string) => 'leads/' + encodeURIComponent(id);
const evidencePath = (id: string, evidenceId: string) => leadPath(id) + '/evidences/' + encodeURIComponent(evidenceId);

export const prospectingClient = {
  listLeads: (signal?: AbortSignal) => request<LeadSummary[]>('leads',undefined,signal),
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
