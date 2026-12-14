import {useEffect, useRef, useState} from 'react';
import {useStore} from '../shared/store-context.ts';
import {
  getCustomerWriteEpoch, getFeishuSyncEpoch, isClientModeActive, nextCustomerOpSeq, snapshotCustomerWriteEpochs,
} from './feishu-sync-state.ts';
import type {Notify} from '../shared/ui-interactions.ts';
import {readableError} from '../shared/ui-errors.ts';
import {readFeishuMeta, saveFeishuMeta, needsRefresh, pullFeishu, type FeishuSyncMeta} from './feishu-client.ts';
import type {FeishuCacheRecord, FeishuLogRecord} from './feishu-types.ts';
import {mergeSnapshot} from './merge.ts';

type Snapshot = {
  records: FeishuCacheRecord[];
  logs: FeishuLogRecord[];
  meta?: FeishuSyncMeta;
  epoch: number;
  customerEpochs: Map<string, number>;
};

export function useFeishuSync(clientMode: boolean, editing?: {editingId: string | null; paused: boolean}) {
  const {setData, flush, notify: show} = useStore();
  const [syncing, setSyncing] = useState(false);
  const [meta, setMeta] = useState(readFeishuMeta);
  const busy = useRef(false);
  const deferred = useRef<Snapshot | null>(null);
  const editor = useRef(editing);
  editor.current = editing;
  const notify: Notify = message => { if (!isClientModeActive()) show(message); };

  function remember(value: FeishuSyncMeta) {
    setMeta(value);
    saveFeishuMeta(value);
  }

  async function apply(snapshot: Snapshot, silent: boolean, resume = false) {
    const {records, logs, meta, epoch} = snapshot;
    const offline = meta?.live === false;
    const source = !meta ? '飞书客户' : offline ? '本地飞书档案' : '飞书线上最新数据';
    const stale = () => isClientModeActive() || (meta && epoch !== getFeishuSyncEpoch());
    const defer = () => {
      // A new draft is independent. Import now so saving it goes through the duplicate-name check.
      const id = editor.current?.editingId;
      if (resume || !id || id === 'new') return false;
      if (!offline) deferred.current = snapshot;
      if (!silent) notify({kind: 'info', text: offline
        ? '右侧客户资料还有未保存的修改，请先点「保存资料」后再更新飞书客户'
        : '飞书有新内容。保存资料时会核对修改，也可点「撤销修改」载入最新值。'});
      return true;
    };
    if (stale() || defer()) return;
    if (!(await flush())) {
      if (!silent) notify({text: '当前页面的修改还没保存好，请稍后再更新客户', kind: 'error'});
      return;
    }
    // A write or a new edit may have started while the previous save was in flight.
    if (stale() || defer()) return;
    if (!offline) deferred.current = null;
    let result!: ReturnType<typeof mergeSnapshot>;
    setData(data => {
      result = mergeSnapshot(data, records, logs, offline,
        id => (snapshot.customerEpochs.get(id) ?? 0) !== getCustomerWriteEpoch(id));
      for (const id of result.stageOrTierChangedIds) nextCustomerOpSeq(id);
      return result.data;
    });
    const saved = !result.changed || await flush();
    if (!saved) {
      if (!silent) notify({text: '已在当前页面更新，暂时没保存到服务器，请留意顶部保存提示', kind: 'error'});
      return;
    }
    if (stale()) return;
    if (meta) remember(meta);
    if (silent) return;
    if (!editor.current) {
      notify(meta?.live ? '已从飞书实时更新大看板数据' : '已读取本机飞书档案');
      return;
    }
    const {added, updated, logsAdded, preservedLocal} = result;
    const parts = [
      added && `新增 ${added} 位`, updated && `更新 ${updated} 位`, logsAdded && `新增跟进 ${logsAdded} 条`,
      preservedLocal && `保留本地修改 ${preservedLocal} 位`,
    ].filter(Boolean).join('、');
    notify(parts ? `${source}已核对，${parts}` : `${source}已是最新状态`);
    if (meta?.warning) notify({text: readableError(meta.warning, '飞书连接不稳定，已保留现有资料'), kind: 'info'});
  }

  async function refresh(force = true, silent = false) {
    if (busy.current || clientMode || isClientModeActive()) return;
    busy.current = true;
    setSyncing(true);
    const epoch = getFeishuSyncEpoch();
    const customerEpochs = snapshotCustomerWriteEpochs();
    try {
      const snapshot = await pullFeishu(force);
      if (snapshot.stale || getFeishuSyncEpoch() !== epoch) {
        if (!silent) notify({text: '刚刚保存了新的修改，请再点一次更新', kind: 'info'});
        return;
      }
      await apply({...snapshot, epoch, customerEpochs}, silent);
    } catch (e) {
      if (!silent) notify({text: readableError(e instanceof Error ? e.message : '', '暂时无法更新飞书客户，请稍后重试'), kind: 'error'});
    } finally {
      busy.current = false;
      setSyncing(false);
    }
  }

  async function importFile(file: File | undefined) {
    if (!file) return;
    const epoch = getFeishuSyncEpoch();
    const customerEpochs = snapshotCustomerWriteEpochs();
    try {
      const parsed = JSON.parse(await file.text());
      const records = Array.isArray(parsed) ? parsed : parsed?.records;
      if (!Array.isArray(records)) throw new Error('没有找到客户名单，请确认选的是飞书导出的客户文件');
      await apply({records, logs: [], epoch, customerEpochs}, false);
    } catch (e) {
      notify({text: readableError(e instanceof Error ? e.message : '', '打不开这份文件，请确认选的是正确的客户文件'), kind: 'error'});
    }
  }

  function deferredRecords(id: string) {
    const pending = deferred.current;
    if (pending && (pending.customerEpochs.get(id) ?? 0) === getCustomerWriteEpoch(id)) return pending.records;
  }

  function settleDeferred(discard = false) {
    const pending = deferred.current;
    deferred.current = null;
    if (pending && !(discard && pending.meta)) void apply(pending, true, true);
  }

  useEffect(() => {
    if (clientMode) return;
    if (!editor.current?.paused && needsRefresh(meta)) void refresh(false, true);
    if (!editor.current) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !editor.current?.paused) void refresh(true, true);
    }, 3 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [clientMode]);

  return {meta, syncing, refresh, remember, notify, importFile, deferredRecords, settleDeferred};
}
