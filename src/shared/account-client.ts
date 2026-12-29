import {draftOwnerKey} from '../persistence.ts';

export type User = {id: string; name: string; phone?: string | null; role: 'admin' | 'member'};
export type Session = {
  configured: boolean;
  user: User | null;
  workspaceId?: string;
  openAccess?: boolean;
  standalone?: boolean;
  allowRegistration?: boolean;
};

export class AccountError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function accountRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    ...(body === undefined ? {} : {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new AccountError(response.status, result.error || '操作未完成，请重试。');
  return result as T;
}

export async function readSession(expectedId?: string) {
  const session = await accountRequest<Session>('/api/session');
  if (!session || (!session.user && typeof session.configured !== 'boolean') ||
    (session.user && !draftOwnerKey(session)) || (expectedId !== undefined && session.user?.id !== expectedId)) {
    throw new Error('无法确认登录状态，请重试。');
  }
  return session;
}
