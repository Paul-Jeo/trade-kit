import {CRM_STAGES, type CrmStage, type CrmTier, type Customer} from '../domain.ts';
import {create, disable, findSameName, restore, update} from '../customers.ts';
import {useStore} from '../shared/store-context.ts';
import {CRM_STAGE_SHORT} from './model.ts';
import {bumpCustomerWriteEpoch, getCustomerOpSeq, nextCustomerOpSeq} from './feishu-sync-state.ts';
import {mergeDrawerDraftChanges, overlayDeferredFeishuRecord} from './drafts.ts';
import {editCrm, patchCustomerCrm, pendingUpdate} from './writeback.ts';
import {toDraft, cleanDraft, type CustomerDraft} from './useCustomerDraft.ts';
import type {useFeishuSync} from './useFeishuSync.ts';
import type {PushUpdates} from './useFeishuWrites.ts';
import type {CustomerFilters} from './useCustomerFilters.ts';

type Change = {stage: CrmStage} | {tier: CrmTier};
export type CustomerActions = ReturnType<typeof useCustomerActions>;

export function useCustomerActions(
  editor: CustomerDraft, filters: CustomerFilters, pull: ReturnType<typeof useFeishuSync>, push: PushUpdates,
) {
  const {getCustomers, setData} = useStore();
  const {drawerId, current, draft, base, reset, setDuplicate} = editor;
  const {pickedIds, clearSelection} = filters;
  const {notify, deferredRecords, settleDeferred} = pull;

  function writeCustomers(change: (items: Customer[]) => Customer[]) {
    setData(d => ({...d, customers: change(d.customers ?? [])}));
  }

  async function closeDrawer() {
    if (await editor.openDrawer(null)) settleDeferred();
  }

  function revertDrawer() {
    reset(drawerId);
    settleDeferred();
  }

  function toggleDisable() {
    if (!current) return;
    writeCustomers(items => items.map(c => c.id !== current.id ? c : c.disabled ? restore(c) : disable(c)));
    notify(current.disabled ? '已恢复使用' : '已停用：新订单里选不到，已有订单照常出单');
  }

  function saveDrawer(allowDuplicate = false) {
    if (!draft) return;
    if (!draft.name.trim()) return notify({text: '请先填写客户名称', kind: 'error'});
    const value = cleanDraft(draft);
    const customers = getCustomers();
    if (!allowDuplicate) {
      const twin = findSameName(customers.filter(c => c.id !== drawerId), value.name);
      if (twin) return setDuplicate(twin);
    }
    setDuplicate(null);
    if (drawerId === 'new') {
      const made = create(value);
      // A pull started before this customer existed must not bind it by name.
      bumpCustomerWriteEpoch(made.id);
      writeCustomers(items => [made, ...items]);
      reset(made.id);
      return notify('客户已建档，可直接跟进或一键转报价单');
    }

    const target = customers.find(c => c.id === drawerId);
    if (!target || !base) return;
    const latest = overlayDeferredFeishuRecord(target, toDraft(target), deferredRecords(target.id), customers);
    const result = mergeDrawerDraftChanges(base, value, latest);
    if (!result.ok) {
      notify({text: `「${result.conflicts.join('、')}」刚有新的修改，请点「撤销修改」查看最新内容后再决定。`, kind: 'error'});
      return;
    }
    const {merged, changedCrmKeys} = result;
    const keys = new Set(changedCrmKeys);
    if (keys.size) merged.crm = editCrm(target.crm ?? {}, merged.crm ?? {}, keys);
    const saved = update(target, merged);
    if (keys.has('stage') || keys.has('tier')) nextCustomerOpSeq(saved.id);
    writeCustomers(items => items.map(c => c.id === saved.id ? saved : c));
    reset(saved.id);
    const item = pendingUpdate(saved, undefined, keys);
    settleDeferred(!!item);
    push(item ? [item] : [], '客户资料与 CRM 跟进信息已保存');
  }

  function applyChange(ids: string[], patch: Change, message: string, undo?: () => void) {
    if (!ids.length) return;
    const selected = new Set(ids);
    for (const id of selected) nextCustomerOpSeq(id);
    if (drawerId && selected.has(drawerId)) editor.applyQuickChange(drawerId, patch);
    const updates = getCustomers().flatMap(c => selected.has(c.id) && c.crm?.recordId
      ? [{customerId: c.id, recordId: c.crm.recordId, ...patch}] : []);
    writeCustomers(items => items.map(c => selected.has(c.id) ? patchCustomerCrm(c, patch) : c));
    push(updates, message, undo);
  }

  function changeWithUndo(c: Customer, patch: Change, previous: Change, message: string, undone: string) {
    const {id, name} = c;
    applyChange([id], patch, message, () => {
      const latest = getCustomers().find(x => x.id === id);
      const matches = 'stage' in patch ? latest?.crm?.stage === patch.stage : latest?.crm?.tier === patch.tier;
      if (!matches || getCustomerOpSeq(id) !== sequence) {
        return notify({text: `「${name}」已有更新的状态修改，旧撤回已失效`, kind: 'info'});
      }
      applyChange([id], previous, undone);
    });
    const sequence = getCustomerOpSeq(id);
  }

  function moveCustomerStageWithUndo(c: Customer, stage: CrmStage) {
    const prev = c.crm?.stage ?? CRM_STAGES[0];
    if (stage !== prev) changeWithUndo(c, {stage}, {stage: prev},
      `已将「${c.name}」移至 ${CRM_STAGE_SHORT[stage]}`, `已将「${c.name}」撤回至 ${CRM_STAGE_SHORT[prev]}`);
  }

  function archiveCustomerWithUndo(c: Customer) {
    const tier = c.crm?.tier ?? 'B';
    if (tier !== 'D') changeWithUndo(c, {tier: 'D'}, {tier},
      `已将「${c.name}」移入 D 档归档`, `已将「${c.name}」恢复回 ${tier} 档`);
  }

  function handleRestoreArchived(c: Customer) {
    const tier = c.crm?.archivedPrevTier ?? 'B';
    applyChange([c.id], {tier}, `已将「${c.name}」恢复到 ${tier} 档`);
  }

  function applyBatchStage(stage: CrmStage) {
    applyChange(pickedIds, {stage}, `已将 ${pickedIds.length} 位客户批量移至「${CRM_STAGE_SHORT[stage]}」`);
    clearSelection();
  }

  function applyBatchTier(tier: CrmTier) {
    applyChange(pickedIds, {tier}, tier === 'D' ? `已批量归档 ${pickedIds.length} 位客户` : `已将 ${pickedIds.length} 位客户设为 ${tier} 档`);
    clearSelection();
  }

  return {closeDrawer, revertDrawer, saveDrawer, toggleDisable, moveCustomerStageWithUndo, archiveCustomerWithUndo,
    handleRestoreArchived, applyBatchStage, applyBatchTier};
}
