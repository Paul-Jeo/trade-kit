import type {ChatPlatform, ChatThread, WaAccount} from '../chat-types.ts';
import {accountStatusLabel} from './chat-utils.ts';

export interface AccountWriteRecord {
  version: number;
  account: WaAccount;
}

export interface ThreadWriteRecord {
  version: number;
  thread: ChatThread;
}

export interface CommittedThreadFilter {
  platform?: ChatPlatform;
  memberId?: string;
  accountId?: string;
  q?: string;
  needsReply: boolean;
}

export interface CommittedThreadPage {
  epoch: number;
  filter: CommittedThreadFilter;
  offset: number;
  hasMore: boolean;
}

export function reconcileLinkModalTarget(
  modalTarget: ChatThread | null,
  selectedThreadId: string | null,
): ChatThread | null {
  if (!modalTarget || !selectedThreadId || modalTarget.id !== selectedThreadId) return null;
  return modalTarget;
}

export function canSubmitLinkModal(
  modalTarget: ChatThread | null,
  targetThreadId: string,
  selectedThreadId: string | null,
): boolean {
  return !!modalTarget && modalTarget.id === targetThreadId && selectedThreadId === targetThreadId;
}

export function accountStatusToast(
  account: Pick<WaAccount, 'status'>,
): {text: string; kind: 'success' | 'info'} {
  if (account.status === 'active') return {text: '账号已启用', kind: 'success'};
  if (account.status === 'disabled') return {text: '账号已停用', kind: 'success'};
  return {text: `账号当前状态：${accountStatusLabel(account.status)}`, kind: 'info'};
}

export function customerLinkToast(
  thread: Pick<ChatThread, 'customerId'>,
): {text: string; kind: 'success'} {
  return {text: thread.customerId ? '已关联客户' : '已解除客户关联', kind: 'success'};
}

export function reconcileAccountsSnapshot(
  fetched: readonly WaAccount[],
  readVersion: number,
  writes: ReadonlyMap<string, AccountWriteRecord>,
): WaAccount[] {
  return fetched.map(item => {
    const written = writes.get(item.id);
    return written && written.version > readVersion ? written.account : item;
  });
}

export function reconcileThreadSnapshot(
  fetched: ChatThread,
  readVersion: number,
  writes: ReadonlyMap<string, ThreadWriteRecord>,
): ChatThread {
  const written = writes.get(fetched.id);
  if (!written || written.version <= readVersion) return fetched;
  return {
    ...fetched,
    customerId: written.thread.customerId,
    customer: written.thread.customer,
    customerCandidates: written.thread.customerCandidates,
  };
}

export function reconcileThreadListSnapshot(
  fetched: readonly ChatThread[],
  readVersion: number,
  writes: ReadonlyMap<string, ThreadWriteRecord>,
): ChatThread[] {
  return fetched.map(item => reconcileThreadSnapshot(item, readVersion, writes));
}

export function canLoadMoreThreads({
  threadsLoading,
  loadingMoreThreads,
  committedPage,
  currentEpoch,
}: {
  threadsLoading: boolean;
  loadingMoreThreads: boolean;
  committedPage: CommittedThreadPage | null;
  currentEpoch: number;
}): boolean {
  return (
    !threadsLoading &&
    !loadingMoreThreads &&
    !!committedPage &&
    committedPage.hasMore &&
    committedPage.epoch === currentEpoch
  );
}

export function shouldApplyThreadPage(
  requestEpoch: number,
  currentEpoch: number,
  aborted: boolean,
): boolean {
  return !aborted && requestEpoch === currentEpoch;
}

export function shouldApplyMessagesResponse({
  requestEpoch,
  currentEpoch,
  requestThreadId,
  currentThreadId,
  aborted,
}: {
  requestEpoch: number;
  currentEpoch: number;
  requestThreadId: string;
  currentThreadId: string | null;
  aborted: boolean;
}): boolean {
  return !aborted && requestEpoch === currentEpoch && requestThreadId === currentThreadId;
}

export function shouldScrollMessagesToBottom({
  pendingBottomScroll,
  messagesLoading,
  containerClientHeight,
}: {
  pendingBottomScroll: boolean;
  messagesLoading: boolean;
  containerClientHeight: number;
}): boolean {
  return pendingBottomScroll && !messagesLoading && containerClientHeight > 0;
}
