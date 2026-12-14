import {useMemo} from 'react';
import type {Customer} from '../domain.ts';
import {useStore} from '../shared/store-context.ts';
import {
  bumpCustomerWriteEpoch, bumpFeishuSyncEpoch, enqueueFeishuWrite, feishuPendingWrites,
} from './feishu-sync-state.ts';
import type {Notify} from '../shared/ui-interactions.ts';
import {readableError} from '../shared/ui-errors.ts';
import {FEISHU_BATCH_LIMIT, type FeishuPushItem} from './feishu-types.ts';
import {sendFeishuUpdates, type FeishuSyncMeta} from './feishu-client.ts';
import {buildPendingFeishuPushItems, confirmFeishuWrites, reconcileQueuedFeishuItem} from './writeback.ts';

export type FeishuWrites = ReturnType<typeof useFeishuWrites>;
export type PushUpdates = FeishuWrites['pushUpdatesToFeishu'];

export function useFeishuWrites(customers: Customer[], notify: Notify, remember: (meta: FeishuSyncMeta) => void) {
  const {getCustomers, setData} = useStore();
  const pendingCustomerIds = useMemo(() => new Set(buildPendingFeishuPushItems(customers).map(p => p.customerId)), [customers]);

  function retryPendingFeishu(subset?: readonly Customer[]) {
    const source = (subset ?? getCustomers()).filter(c => !feishuPendingWrites.has(c.id));
    const items = buildPendingFeishuPushItems(source);
    if (items.length) pushUpdatesToFeishu(items, `已重试回写 ${items.length} 位客户`);
    else notify('正在发送或已保存，无需重复操作');
  }

  function pushUpdatesToFeishu(items: FeishuPushItem[], okMessage: string, undo?: () => void) {
    const success = (text: string) => notify(undo ? {text, actionLabel: '撤回', onAction: undo} : text);
    const valid = items.filter(x => /^rec[A-Za-z0-9_-]+$/.test(x.recordId));
    if (!valid.length) return success(okMessage);
    bumpFeishuSyncEpoch();
    for (const {customerId} of valid) {
      bumpCustomerWriteEpoch(customerId);
      feishuPendingWrites.set(customerId, (feishuPendingWrites.get(customerId) ?? 0) + 1);
    }
    void enqueueFeishuWrite(async () => {
      const sent: FeishuPushItem[] = [];
      const failed = new Set<string>();
      let mode = 'lark-cli', reason = '';
      for (let i = 0; i < valid.length; i += FEISHU_BATCH_LIMIT) {
        // Read through the store even if a different page is now open.
        const live = new Map(getCustomers().map(c => [c.id, c]));
        const chunk = valid.slice(i, i + FEISHU_BATCH_LIMIT)
          .flatMap(item => reconcileQueuedFeishuItem(item, live.get(item.customerId)) ?? []);
        if (!chunk.length) continue;
        try {
          const result = await sendFeishuUpdates(chunk);
          mode = result.mode || mode;
          bumpFeishuSyncEpoch();
          for (const item of chunk) {
            if (!result.confirmed.has(item.recordId)) {
              failed.add(item.customerId);
              continue;
            }
            bumpCustomerWriteEpoch(item.customerId);
            sent.push(item);
          }
        } catch (e) {
          for (const item of chunk) failed.add(item.customerId);
          reason ||= readableError(e instanceof Error ? e.message : '', '连接飞书失败');
        }
      }

      const settled = new Set<string>();
      for (const {customerId} of valid) {
        const left = (feishuPendingWrites.get(customerId) ?? 1) - 1;
        if (left > 0) feishuPendingWrites.set(customerId, left);
        else {
          feishuPendingWrites.delete(customerId);
          settled.add(customerId);
        }
      }
      if (sent.length) {
        setData(d => ({...d, customers: confirmFeishuWrites(d.customers ?? [], sent, settled)}));
        remember({live: true, mode, fetchedAt: new Date().toISOString()});
      }
      if (failed.size) {
        const partial = sent.length ? `已回写 ${sent.length} 位，其余 ${failed.size} 位` : '';
        notify({
          text: `${okMessage}，但${partial}暂未回写飞书（${reason || '飞书尚未确认'}），修改已保留`,
          kind: 'error', actionLabel: '重试未完成项',
          onAction: () => retryPendingFeishu(getCustomers().filter(c => failed.has(c.id))),
        });
      } else if (sent.length) success(`${okMessage}（已实时回写飞书）`);
    });
  }

  return {pushUpdatesToFeishu, pendingCustomerIds, retryPendingFeishu};
}
