import type {
  ItineraryConflict,
  ItineraryItem,
  ItineraryListFilter,
  ItineraryPatchInput,
  ItineraryWriteInput,
  MeetingMinute,
  MeetingMinuteCreateResult,
  MeetingMinuteListFilter,
  MeetingMinutePatchInput,
  MeetingMinuteWriteInput,
} from '../itinerary-types.ts';

export class ItineraryRequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(
  url: string,
  options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {
    method,
    headers,
    signal: options.signal,
    body: options.body !== undefined ? JSON.stringify(options.body) : method !== 'GET' ? '{}' : undefined,
  });
  if (response.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('trade-kit-session-expired'));
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new ItineraryRequestError(
      response.status,
      typeof payload.error === 'string' && payload.error ? payload.error : '请求失败，请稍后重试',
    );
  }
  return response.json();
}

function queryString(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, value);
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

export function fetchItineraries(filter: ItineraryListFilter = {}, signal?: AbortSignal) {
  return request<{ items: ItineraryItem[]; owners: string[] }>(
    '/api/itineraries' + queryString({
      from: filter.from,
      to: filter.to,
      customerId: filter.customerId,
      status: filter.status,
      owner: filter.owner,
      visitType: filter.visitType,
      q: filter.q,
    }),
    { signal },
  );
}

export function fetchItineraryConflicts(
  params: { owner: string; startAt: string; endAt: string; excludeId?: string },
  signal?: AbortSignal,
) {
  return request<{ conflicts: ItineraryConflict[] }>(
    '/api/itineraries/conflicts' + queryString({
      owner: params.owner,
      startAt: params.startAt,
      endAt: params.endAt,
      excludeId: params.excludeId,
    }),
    { signal },
  );
}

export function createItinerary(input: ItineraryWriteInput, signal?: AbortSignal) {
  return request<{ item: ItineraryItem; conflicts: ItineraryConflict[] }>('/api/itineraries', {
    method: 'POST',
    body: input,
    signal,
  });
}

export function updateItinerary(id: string, patch: ItineraryPatchInput, signal?: AbortSignal) {
  return request<{ item: ItineraryItem; conflicts: ItineraryConflict[] }>(
    `/api/itineraries/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: patch, signal },
  );
}

export function deleteItinerary(id: string, signal?: AbortSignal) {
  return request<{ ok: true; id: string }>(`/api/itineraries/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  });
}

export function fetchCustomerItinerariesAndMinutes(customerId: string, signal?: AbortSignal) {
  return request<{ customerId: string; itineraries: ItineraryItem[]; minutes: MeetingMinute[] }>(
    `/api/itineraries/customer/${encodeURIComponent(customerId)}`,
    { signal },
  );
}

export function fetchMeetingMinutes(filter: MeetingMinuteListFilter = {}, signal?: AbortSignal) {
  return request<{ items: MeetingMinute[] }>(
    '/api/meeting-minutes' + queryString({
      customerId: filter.customerId,
      itineraryId: filter.itineraryId,
      from: filter.from,
      to: filter.to,
      q: filter.q,
    }),
    { signal },
  );
}

export function createMeetingMinute(input: MeetingMinuteWriteInput, signal?: AbortSignal) {
  return request<MeetingMinuteCreateResult>('/api/meeting-minutes', {
    method: 'POST',
    body: input,
    signal,
  });
}

export function updateMeetingMinute(id: string, patch: MeetingMinutePatchInput, signal?: AbortSignal) {
  return request<{ item: MeetingMinute }>(`/api/meeting-minutes/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
    signal,
  });
}

export function toggleMinuteActionItem(minuteId: string, itemId: string, done: boolean, signal?: AbortSignal) {
  return request<{ item: MeetingMinute }>(
    `/api/meeting-minutes/${encodeURIComponent(minuteId)}/action-items/${encodeURIComponent(itemId)}`,
    { method: 'PATCH', body: { done }, signal },
  );
}

export function syncMeetingMinuteToCrm(minuteId: string, signal?: AbortSignal) {
  return request<{ item: MeetingMinute; eventId: string; alreadySynced: boolean }>(
    `/api/meeting-minutes/${encodeURIComponent(minuteId)}/sync-crm`,
    { method: 'POST', signal },
  );
}

export function deleteMeetingMinute(id: string, signal?: AbortSignal) {
  return request<{ ok: true; id: string }>(`/api/meeting-minutes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  });
}
