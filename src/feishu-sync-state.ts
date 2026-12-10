import type {Customer} from './domain';

/**
 * Shared client-side synchronization state between OverviewPage, CustomerLibrary,
 * and PresentationMode so cross-page Feishu pulls, writebacks, undo actions,
 * and client-presentation shields always share one consistent truth — even across route remounts.
 */
let feishuSyncEpoch = 0;
let clientModeActive = false;
let latestWorkspaceCustomers: Customer[] = [];

export const feishuPendingWrites = new Map<string, number>();
export const customerOpSeq = new Map<string, number>();
const customerWriteEpoch = new Map<string, number>();

let writeChain: Promise<void> = Promise.resolve();

export function getFeishuSyncEpoch(): number {
  return feishuSyncEpoch;
}

export function bumpFeishuSyncEpoch(): number {
  return ++feishuSyncEpoch;
}

export function getCustomerWriteEpoch(customerId: string): number {
  return customerWriteEpoch.get(customerId) ?? 0;
}

export function bumpCustomerWriteEpoch(customerId: string): number {
  const next = (customerWriteEpoch.get(customerId) ?? 0) + 1;
  customerWriteEpoch.set(customerId, next);
  return next;
}

export function snapshotCustomerWriteEpochs(): Map<string, number> {
  return new Map(customerWriteEpoch);
}

export function getLatestWorkspaceCustomers(): Customer[] {
  return latestWorkspaceCustomers;
}

export function setLatestWorkspaceCustomers(list: Customer[]): void {
  latestWorkspaceCustomers = list;
}

export function enqueueFeishuWrite(task: () => Promise<void>): Promise<void> {
  const next = writeChain.then(task);
  writeChain = next.catch(() => {});
  return next;
}

export function nextCustomerOpSeq(customerId: string): number {
  const next = (customerOpSeq.get(customerId) ?? 0) + 1;
  customerOpSeq.set(customerId, next);
  return next;
}

export function getCustomerOpSeq(customerId: string): number {
  return customerOpSeq.get(customerId) ?? 0;
}

export function setClientModeFlag(on: boolean) {
  clientModeActive = on;
}

export function isClientModeActive(): boolean {
  return clientModeActive;
}
