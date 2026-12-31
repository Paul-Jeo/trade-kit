import type { OverviewPriorityQueue } from '../overview-domain.ts';

export class OverviewPriorityQueueError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function fetchOverviewPriorityQueue(
  options: { companyId?: string; asOf?: string } = {},
  signal?: AbortSignal,
): Promise<OverviewPriorityQueue> {
  const params = new URLSearchParams();
  if (options.companyId) params.set('companyId', options.companyId);
  if (options.asOf) params.set('asOf', options.asOf);
  const qs = params.toString();
  const response = await fetch(`/api/overview/priority-queue${qs ? `?${qs}` : ''}`, { signal });
  if (response.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('trade-kit-session-expired'));
  }
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new OverviewPriorityQueueError(
      response.status,
      typeof err?.error === 'string' && err.error ? err.error : '今日优先行动队列暂时不可用，请稍后重试',
    );
  }
  return response.json();
}
