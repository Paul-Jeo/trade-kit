import {useRef, useState} from 'react';
import {
  type CrmActionCommand, type CrmActionRequest, type CrmActiveTier, type CrmOpportunity,
  type CrmOpportunityStage, type CrmTagDefinition,
} from '../crm-domain.ts';
import {uid, type Customer} from '../domain.ts';
import {create, disable, findSameName, restore, update, type CustomerInput as MasterDraft} from '../customers.ts';
import {
  CRM_CONFLICT_MESSAGE, isAbortError, isCrmConflictError, useCrmStore,
} from '../shared/crm-store.tsx';
import {
  CRM_BATCH_LIMIT, CRM_BOARD_COLUMNS, type CrmBoardColumnKey, type CrmProfileRow,
} from '../shared/crm-view-model.ts';
import {useStore} from '../shared/store-context.ts';
import {guardCrmNotify} from '../shared/presentation-state.ts';
import {mergeDrawerDraftChanges} from './drafts.ts';
import {
  cleanMasterDraft, EMPTY_CRM_BASE, toMasterDraft, type CrmProfileDraft, type CustomerDraft,
} from './useCustomerDraft.ts';
import type {CustomerFilters} from './useCustomerFilters.ts';

export type CustomerActions = ReturnType<typeof useCustomerActions>;

type ProfilePatch = Extract<CrmActionCommand, {kind: 'update_profile'}>['patch'];

function buildProfilePatch(base: CrmProfileDraft, edited: CrmProfileDraft): ProfilePatch {
  const patch: ProfilePatch = {};
  if (edited.tier !== base.tier) patch.tier = edited.tier || null;
  if (edited.owner.trim() !== base.owner.trim()) patch.owner = edited.owner.trim() || null;
  if (edited.nextFollowup !== base.nextFollowup) patch.nextFollowup = edited.nextFollowup || null;
  if (edited.nextAction.trim() !== base.nextAction.trim()) patch.nextAction = edited.nextAction.trim() || null;
  if (edited.cityPort.trim() !== base.cityPort.trim()) patch.cityPort = edited.cityPort.trim() || null;
  if (edited.cycle.trim() !== base.cycle.trim()) patch.cycle = edited.cycle.trim() || null;
  if (edited.needs.trim() !== base.needs.trim()) patch.needs = edited.needs.trim() || null;
  if (edited.latestSummary.trim() !== base.latestSummary.trim()) patch.latestSummary = edited.latestSummary.trim() || null;
  if (edited.doNotContact !== base.doNotContact) patch.doNotContact = edited.doNotContact;
  return patch;
}

function nextOpId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : uid();
}

function boardTargetLabel(target: CrmBoardColumnKey | 'paused' | 'lost'): string {
  if (target === 'paused') return '暂缓';
  if (target === 'lost') return '输单';
  return CRM_BOARD_COLUMNS.find(c => c.key === target)?.label ?? target;
}

function applyOpportunityTransition(
  opp: CrmOpportunity,
  target: CrmBoardColumnKey | 'paused' | 'lost',
  now: string,
): CrmOpportunity {
  if (target === 'won') {
    return {...opp, status: 'won', wonAt: opp.wonAt ?? now, wonBasis: opp.wonBasis ?? 'manual'};
  }
  if (target === 'paused') {
    return {...opp, status: 'paused'};
  }
  if (target === 'lost') {
    return {...opp, status: 'lost', lostAt: opp.lostAt ?? now, lostFromStage: opp.lostFromStage ?? opp.stage};
  }
  return {...opp, stage: target, status: 'open'};
}

type FrozenCrmSubmission = {
  customerId: string;
  patchKey: string;
  request: CrmActionRequest;
};

type FailedMasterAttempt = {
  customerId: string;
  base: MasterDraft;
  attempted: MasterDraft;
};

const MASTER_DRAFT_KEYS: readonly (keyof MasterDraft)[] = [
  'name', 'address', 'contact', 'phone', 'registration', 'email', 'note', 'language', 'currency',
];

function effectiveLatestMasterDraft(
  latest: MasterDraft,
  base: MasterDraft,
  failedAttempt: FailedMasterAttempt | null,
  customerId: string,
): MasterDraft {
  if (!failedAttempt || failedAttempt.customerId !== customerId) return latest;
  const effective: MasterDraft = {...latest};
  for (const key of MASTER_DRAFT_KEYS) {
    if (latest[key] === failedAttempt.attempted[key] && base[key] === failedAttempt.base[key]) {
      if (failedAttempt.base[key] === undefined) {
        delete effective[key];
      } else {
        (effective as Record<string, unknown>)[key] = failedAttempt.base[key];
      }
    }
  }
  return effective;
}

export function useCustomerActions(editor: CustomerDraft, filters: CustomerFilters) {
  const {getCustomers, setData, flush, notify: rawNotify} = useStore();
  const crm = useCrmStore();
  const notify = guardCrmNotify(rawNotify);
  const {
    drawerId, current, currentProfile, masterDraft, crmDraft, masterBase, crmBase,
    masterDirty, crmDirty, reset, resetCrmIfUnchanged,
    beginMasterSave, endMasterSave, beginCrmSave, endCrmSave, clearInFlightSaves,
    promoteNewToExisting, ensurePendingCreateId, setDuplicate,
  } = editor;
  const {
    displayMode, pickedIds, pickedOpps, clearSelection,
    primaryOppByCustomer, matchedOppsByCustomer, stage, status,
  } = filters;

  const drawerSavingRef = useRef(false);
  const [drawerSaving, setDrawerSaving] = useState(false);
  const frozenCrmRef = useRef<FrozenCrmSubmission | null>(null);
  const failedMasterAttemptRef = useRef<FailedMasterAttempt | null>(null);
  const prevDrawerIdRef = useRef(drawerId);
  if (prevDrawerIdRef.current !== drawerId) {
    if (frozenCrmRef.current && frozenCrmRef.current.customerId !== drawerId) {
      frozenCrmRef.current = null;
    }
    if (failedMasterAttemptRef.current && failedMasterAttemptRef.current.customerId !== drawerId) {
      failedMasterAttemptRef.current = null;
    }
    prevDrawerIdRef.current = drawerId;
  }

  function writeCustomers(change: (items: Customer[]) => Customer[]) {
    setData(d => ({...d, customers: change(d.customers ?? [])}));
  }

  function handleActionError(error: unknown, fallback: string) {
    if (isAbortError(error)) return;
    if (isCrmConflictError(error)) {
      notify({text: CRM_CONFLICT_MESSAGE, kind: 'error'});
      void crm.refresh();
      return;
    }
    const text = error instanceof Error && error.message ? error.message : fallback;
    notify({text, kind: 'error'});
  }

  async function closeDrawer() {
    if (drawerSavingRef.current) return;
    const closed = await editor.openDrawer(null);
    if (closed) {
      frozenCrmRef.current = null;
      failedMasterAttemptRef.current = null;
    }
  }

  function revertDrawer() {
    if (drawerSavingRef.current) return;
    frozenCrmRef.current = null;
    failedMasterAttemptRef.current = null;
    reset(drawerId);
  }

  function buildOrReuseCrmRequest(
    customerId: string,
    patch: ProfilePatch,
    expectedVersion: number | undefined,
  ): FrozenCrmSubmission {
    const patchKey = JSON.stringify(patch);
    const existing = frozenCrmRef.current;
    if (existing && existing.customerId === customerId && existing.patchKey === patchKey) {
      return existing;
    }
    const next: FrozenCrmSubmission = {
      customerId,
      patchKey,
      request: {
        opId: nextOpId(),
        expectedVersions: expectedVersion !== undefined ? {profiles: {[customerId]: expectedVersion}} : {},
        commands: [{kind: 'update_profile', customerId, patch}],
      },
    };
    frozenCrmRef.current = next;
    return next;
  }

  async function toggleDisable() {
    if (!current || drawerSavingRef.current) return;
    drawerSavingRef.current = true;
    setDrawerSaving(true);
    const targetId = current.id;
    const wasDisabled = Boolean(current.disabled);
    try {
      writeCustomers(items => items.map(c => c.id !== targetId ? c : wasDisabled ? restore(c) : disable(c)));
      const saved = await flush();
      if (!saved) {
        notify({
          text: `${wasDisabled ? '恢复使用' : '停用客户'}暂未保存到服务器，请稍后重试`,
          kind: 'error',
        });
        return;
      }
      await crm.refresh();
      notify(wasDisabled ? '已恢复使用' : '已停用：新订单里选不到，已有订单照常出单');
    } finally {
      clearInFlightSaves();
      drawerSavingRef.current = false;
      setDrawerSaving(false);
    }
  }

  async function saveDrawer(allowDuplicate = false) {
    if (drawerSavingRef.current || !masterDraft) return;
    if (!masterDraft.name.trim()) {
      notify({text: '请先填写客户名称', kind: 'error'});
      return;
    }
    drawerSavingRef.current = true;
    setDrawerSaving(true);
    try {
      const submittedMaster = structuredClone(masterDraft);
      const submittedCrm = crmDraft ? structuredClone(crmDraft) : null;
      const cleanedMaster = cleanMasterDraft(submittedMaster);
      const customers = getCustomers();

      if (drawerId === 'new') {
        const pendingId = ensurePendingCreateId();
        if (!allowDuplicate) {
          const twin = findSameName(customers.filter(c => c.id !== pendingId), cleanedMaster.name);
          if (twin) {
            setDuplicate(twin);
            return;
          }
        }
        setDuplicate(null);
        const now = new Date().toISOString();
        const existingPending = customers.find(c => c.id === pendingId);
        beginMasterSave(submittedMaster);
        if (submittedCrm) beginCrmSave(submittedCrm);
        if (existingPending) {
          writeCustomers(items => items.map(c => c.id === pendingId
            ? {...c, ...cleanedMaster, updated: now}
            : c));
        } else {
          const made: Customer = {...create(cleanedMaster), id: pendingId, updated: now};
          writeCustomers(items => [made, ...items]);
        }

        const savedWorkspace = await flush();
        if (!savedWorkspace) {
          endMasterSave(submittedMaster, false);
          if (submittedCrm) endCrmSave(submittedCrm, false);
          notify({text: '客户主档暂未保存到服务器，草稿已保留，请点击「保存资料」重试', kind: 'error'});
          return;
        }

        const initialPatch = submittedCrm ? buildProfilePatch(EMPTY_CRM_BASE, submittedCrm) : {};
        const hasInitialCrm = Object.keys(initialPatch).length > 0;
        promoteNewToExisting(pendingId, submittedMaster, hasInitialCrm && submittedCrm ? submittedCrm : undefined);

        if (hasInitialCrm && submittedCrm) {
          const submission = buildOrReuseCrmRequest(pendingId, initialPatch, undefined);
          try {
            await crm.execute(submission.request, pendingId);
            if (frozenCrmRef.current === submission) frozenCrmRef.current = null;
            endCrmSave(submittedCrm, true);
            notify('客户已建档，可直接跟进或一键转报价单');
          } catch (err) {
            endCrmSave(submittedCrm, false);
            if (!isAbortError(err)) {
              if (isCrmConflictError(err) && err.versions !== undefined && frozenCrmRef.current === submission) {
                frozenCrmRef.current = null;
              }
              notify({
                text: '客户主档已保存，但跟进资料暂未保存到服务器，已保留填写内容，请点击「保存资料」重试',
                kind: 'error',
              });
            }
            return;
          }
        } else {
          await crm.refresh();
          notify('客户已建档，可直接跟进或一键转报价单');
        }
        return;
      }

      // Existing customer: strict write boundary separation + accurate dual-write status
      let masterOutcome: 'skipped' | 'saved' | 'failed' = 'skipped';
      let crmOutcome: 'skipped' | 'saved' | 'failed' | 'conflict' = 'skipped';

      if (masterDirty && drawerId && masterBase) {
        if (!allowDuplicate) {
          const twin = findSameName(customers.filter(c => c.id !== drawerId), cleanedMaster.name);
          if (twin) {
            setDuplicate(twin);
            return;
          }
        }
        setDuplicate(null);
        const target = customers.find(c => c.id === drawerId);
        if (!target) return;
        const effectiveLatest = effectiveLatestMasterDraft(
          toMasterDraft(target),
          masterBase,
          failedMasterAttemptRef.current,
          drawerId,
        );
        const result = mergeDrawerDraftChanges(
          {...masterBase, crm: undefined},
          {...cleanedMaster, crm: undefined},
          {...effectiveLatest, crm: undefined},
        );
        if (!result.ok) {
          notify({
            text: `「${result.conflicts.join('、')}」刚有新的修改，请点「撤销修改」查看最新内容后再决定。`,
            kind: 'error',
          });
          return;
        }
        const nextCustomer = update(target, {...result.merged, crm: target.crm});
        beginMasterSave(submittedMaster, masterBase);
        writeCustomers(items => items.map(c => c.id === nextCustomer.id ? nextCustomer : c));
        const flushed = await flush();
        if (flushed) {
          failedMasterAttemptRef.current = null;
          masterOutcome = 'saved';
          endMasterSave(submittedMaster, true);
        } else {
          failedMasterAttemptRef.current = {
            customerId: nextCustomer.id,
            base: effectiveLatest,
            attempted: toMasterDraft(nextCustomer),
          };
          masterOutcome = 'failed';
          endMasterSave(submittedMaster, false);
        }
      }

      if (crmDirty && drawerId && submittedCrm && crmBase) {
        const patch = buildProfilePatch(crmBase, submittedCrm);
        if (Object.keys(patch).length > 0) {
          const expectedVersion = crm.snapshot?.versions.profiles[drawerId] ?? currentProfile?.version;
          const submission = buildOrReuseCrmRequest(drawerId, patch, expectedVersion);
          beginCrmSave(submittedCrm, crmBase);
          try {
            await crm.execute(submission.request, drawerId);
            if (frozenCrmRef.current === submission) frozenCrmRef.current = null;
            crmOutcome = 'saved';
            endCrmSave(submittedCrm, true);
          } catch (err) {
            endCrmSave(submittedCrm, false);
            if (isAbortError(err)) return;
            if (isCrmConflictError(err)) {
              if (err.versions !== undefined && frozenCrmRef.current === submission) {
                frozenCrmRef.current = null;
              }
              crmOutcome = 'conflict';
              void crm.refresh();
            } else {
              crmOutcome = 'failed';
            }
          }
        } else {
          resetCrmIfUnchanged(submittedCrm);
        }
      } else if (masterOutcome === 'saved') {
        await crm.refresh();
      }

      if (masterOutcome === 'saved' && crmOutcome === 'saved') {
        notify('客户主档与跟进资料已保存');
      } else if (masterOutcome === 'saved' && crmOutcome === 'skipped') {
        notify('单证开票与联系资料已保存');
      } else if (masterOutcome === 'skipped' && crmOutcome === 'saved') {
        notify('客户跟进资料已保存');
      } else if (masterOutcome === 'saved' && crmOutcome === 'conflict') {
        notify({text: `单证开票与联系资料已保存；${CRM_CONFLICT_MESSAGE}`, kind: 'error'});
      } else if (masterOutcome === 'saved' && crmOutcome === 'failed') {
        notify({text: '单证开票与联系资料已保存，但跟进资料暂未保存，请重试', kind: 'error'});
      } else if (masterOutcome === 'failed' && crmOutcome === 'saved') {
        notify({text: '跟进资料已保存，但单证开票与联系资料暂未保存到服务器，请重试', kind: 'error'});
      } else if (masterOutcome === 'failed' && (crmOutcome === 'failed' || crmOutcome === 'conflict')) {
        notify({text: '客户主档与跟进资料均未保存到服务器，草稿已保留，请重试', kind: 'error'});
      } else if (masterOutcome === 'failed') {
        notify({text: '单证开票与联系资料暂未保存到服务器，草稿已保留，请点击「保存资料」重试', kind: 'error'});
      } else if (crmOutcome === 'conflict') {
        notify({text: CRM_CONFLICT_MESSAGE, kind: 'error'});
      } else if (crmOutcome === 'failed') {
        notify({text: '客户跟进资料暂未保存，草稿已保留，请重试', kind: 'error'});
      }
    } finally {
      clearInFlightSaves();
      drawerSavingRef.current = false;
      setDrawerSaving(false);
    }
  }

  async function moveOpportunityWithUndo(
    opp: CrmOpportunity,
    customerName: string,
    target: CrmBoardColumnKey | 'paused' | 'lost',
  ) {
    const currentKey = opp.status === 'won' ? 'won' : opp.status === 'open' ? opp.stage : opp.status;
    if (currentKey === target) return;
    const now = new Date().toISOString();
    const nextOpp = applyOpportunityTransition(opp, target, now);
    const expectedVersion = crm.snapshot?.versions.opportunities[opp.id] ?? opp.version;
    try {
      const receipt = await crm.execute({
        opId: nextOpId(),
        expectedVersions: {opportunities: {[opp.id]: expectedVersion}},
        commands: [{kind: 'save_opportunity', opportunity: nextOpp}],
      }, opp.customerId);
      const afterVersion = receipt.versions.opportunities?.[opp.id] ?? (expectedVersion + 1);
      notify({
        text: `已将「${customerName}」移至 ${boardTargetLabel(target)}`,
        actionLabel: '撤回',
        onAction: () => {
          void (async () => {
            try {
              await crm.execute({
                opId: nextOpId(),
                expectedVersions: {opportunities: {[opp.id]: afterVersion}},
                commands: [{kind: 'save_opportunity', opportunity: {...opp, version: afterVersion}}],
              }, opp.customerId);
              notify(`已撤回「${customerName}」的阶段调整`);
            } catch (err) {
              if (isAbortError(err)) return;
              if (isCrmConflictError(err)) {
                notify({text: `「${customerName}」已有更新的状态修改，旧撤回已失效`, kind: 'info'});
                void crm.refresh();
              } else {
                handleActionError(err, '撤回失败，请刷新后重试');
              }
            }
          })();
        },
      });
    } catch (err) {
      handleActionError(err, '更新商机阶段失败，请稍后重试');
    }
  }

  async function saveOpportunityCard(opp: CrmOpportunity, isNew = false): Promise<boolean> {
    const expectedVersion = isNew ? undefined : (crm.snapshot?.versions.opportunities[opp.id] ?? opp.version);
    try {
      await crm.execute({
        opId: nextOpId(),
        expectedVersions: expectedVersion !== undefined ? {opportunities: {[opp.id]: expectedVersion}} : {},
        commands: [{kind: 'save_opportunity', opportunity: opp}],
      }, opp.customerId);
      notify(isNew ? `已新建商机「${opp.title}」` : `已更新商机「${opp.title}」`);
      return true;
    } catch (err) {
      handleActionError(err, isNew ? '新建商机失败，请稍后重试' : '保存商机失败，请稍后重试');
      return false;
    }
  }

  async function acceptOrderStageHint(opp: CrmOpportunity, customerName: string, targetStage: CrmOpportunityStage) {
    await moveOpportunityWithUndo(opp, customerName, targetStage);
  }

  async function archiveCustomerWithUndo(profile: Pick<CrmProfileRow, 'customerId' | 'name' | 'version'>) {
    const expectedVersion = crm.snapshot?.versions.profiles[profile.customerId] ?? profile.version;
    try {
      const receipt = await crm.execute({
        opId: nextOpId(),
        expectedVersions: {profiles: {[profile.customerId]: expectedVersion}},
        commands: [{kind: 'update_profile', customerId: profile.customerId, patch: {archivedAt: new Date().toISOString()}}],
      }, profile.customerId);
      const afterVersion = receipt.versions.profiles?.[profile.customerId] ?? (expectedVersion + 1);
      notify({
        text: `已将「${profile.name}」移入归档池`,
        actionLabel: '撤回',
        onAction: () => {
          void (async () => {
            try {
              await crm.execute({
                opId: nextOpId(),
                expectedVersions: {profiles: {[profile.customerId]: afterVersion}},
                commands: [{kind: 'update_profile', customerId: profile.customerId, patch: {archivedAt: null}}],
              }, profile.customerId);
              notify(`已将「${profile.name}」恢复跟进`);
            } catch (err) {
              if (isAbortError(err)) return;
              if (isCrmConflictError(err)) {
                notify({text: `「${profile.name}」已有更新的状态修改，旧撤回已失效`, kind: 'info'});
                void crm.refresh();
              } else {
                handleActionError(err, '撤回归档失败，请刷新后重试');
              }
            }
          })();
        },
      });
    } catch (err) {
      handleActionError(err, '归档客户失败，请稍后重试');
    }
  }

  async function handleRestoreArchived(profile: Pick<CrmProfileRow, 'customerId' | 'name' | 'tier' | 'version'>) {
    const expectedVersion = crm.snapshot?.versions.profiles[profile.customerId] ?? profile.version;
    const patch: ProfilePatch = {archivedAt: null};
    if (!profile.tier) patch.tier = 'B';
    try {
      await crm.execute({
        opId: nextOpId(),
        expectedVersions: {profiles: {[profile.customerId]: expectedVersion}},
        commands: [{kind: 'update_profile', customerId: profile.customerId, patch}],
      }, profile.customerId);
      notify(`已将「${profile.name}」恢复跟进（${profile.tier ?? 'B'} 档）`);
    } catch (err) {
      handleActionError(err, '恢复归档失败，请稍后重试');
    }
  }

  async function toggleCustomerTag(customerId: string, tagId: string, currentlyLinked: boolean) {
    const expectedVersion = crm.snapshot?.versions.profiles[customerId];
    const command: CrmActionCommand = currentlyLinked
      ? {kind: 'unlink_tag', target: {entityType: 'customer', entityId: customerId, tagId}}
      : {
          kind: 'link_tag',
          link: {
            entityType: 'customer',
            entityId: customerId,
            tagId,
            source: 'manual',
            acceptance: 'confirmed',
            evidenceVersion: 'manual',
          },
        };
    try {
      await crm.execute({
        opId: nextOpId(),
        expectedVersions: expectedVersion !== undefined ? {profiles: {[customerId]: expectedVersion}} : {},
        commands: [command],
      }, customerId);
    } catch (err) {
      handleActionError(err, '更新标签失败，请稍后重试');
    }
  }

  async function saveTagDefinition(tag: CrmTagDefinition): Promise<boolean> {
    const catalogVersion = crm.snapshot?.versions.catalog;
    try {
      await crm.execute({
        opId: nextOpId(),
        expectedVersions: catalogVersion !== undefined ? {catalog: catalogVersion} : {},
        commands: [{kind: 'save_tag', tag}],
      });
      notify(tag.disabled ? `已停用标签「${tag.label}」` : `已保存标签「${tag.label}」`);
      return true;
    } catch (err) {
      handleActionError(err, '保存标签失败，请稍后重试');
      return false;
    }
  }

  function batchCustomerIds(): string[] {
    if (displayMode === 'kanban') return [...new Set(pickedOpps.map(o => o.customerId))];
    return pickedIds;
  }

  const resolvingRef = useRef(false);
  const [resolvingIds, setResolvingIds] = useState<string[]>([]);
  const pendingReplyIds = batchCustomerIds().filter(id => crm.snapshot?.signalsByCustomer[id]?.pendingThreads.length);

  async function resolveCustomerReplies(customerIds: string[]) {
    if (resolvingRef.current) return;
    const threads = [...new Set(customerIds)].flatMap(id => crm.snapshot?.signalsByCustomer[id]?.pendingThreads ?? []);
    if (!threads.length) return;
    resolvingRef.current = true;
    setResolvingIds(customerIds);
    try {
      // The actions endpoint accepts at most 100 commands. execute refreshes the snapshot after each batch.
      for (let i = 0; i < threads.length; i += 100) {
        await crm.execute({
          opId: nextOpId(),
          expectedVersions: {},
          commands: threads.slice(i, i + 100).map(({platform, accountId, threadId, inboundMessageId}) => ({
            kind: 'resolve_reply', platform, accountId, threadId, resolvedInboundMessageId: inboundMessageId,
          })),
        });
      }
      notify('已标记为已处理，无需回复');
    } catch (err) {
      handleActionError(err, '标记失败，请稍后重试');
    } finally {
      resolvingRef.current = false;
      setResolvingIds([]);
    }
  }

  async function applyBatchStage(target: CrmBoardColumnKey) {
    const targetOpps: CrmOpportunity[] = [];
    const seenOppIds = new Set<string>();
    if (displayMode === 'kanban') {
      for (const opp of pickedOpps) {
        if (seenOppIds.has(opp.id)) continue;
        seenOppIds.add(opp.id);
        targetOpps.push(opp);
      }
    } else {
      const stageFiltered = Boolean(stage || status);
      for (const customerId of pickedIds) {
        const candidates = stageFiltered
          ? (matchedOppsByCustomer.get(customerId) ?? [])
          : ([primaryOppByCustomer.get(customerId)].filter((o): o is CrmOpportunity => Boolean(o)));
        for (const opp of candidates) {
          if (seenOppIds.has(opp.id)) continue;
          seenOppIds.add(opp.id);
          targetOpps.push(opp);
        }
      }
    }
    if (!targetOpps.length) return;
    if (targetOpps.length > CRM_BATCH_LIMIT) {
      notify({text: `单次批量移阶段最多支持 ${CRM_BATCH_LIMIT} 个商机，请减少勾选后分批提交`, kind: 'error'});
      return;
    }

    const now = new Date().toISOString();
    const commands: CrmActionCommand[] = [];
    const oppVersions: Record<string, number> = {};
    for (const opp of targetOpps) {
      commands.push({kind: 'save_opportunity', opportunity: applyOpportunityTransition(opp, target, now)});
      oppVersions[opp.id] = crm.snapshot?.versions.opportunities[opp.id] ?? opp.version;
    }
    try {
      await crm.execute({
        opId: nextOpId(),
        expectedVersions: {opportunities: oppVersions},
        commands,
      });
      notify(`已将 ${commands.length} 个商机批量移至「${boardTargetLabel(target)}」`);
      clearSelection();
    } catch (err) {
      handleActionError(err, '批量修改阶段失败，请刷新后重试');
    }
  }

  async function applyBatchTier(tier: CrmActiveTier) {
    const customerIds = batchCustomerIds();
    if (!customerIds.length) return;
    if (customerIds.length > CRM_BATCH_LIMIT) {
      notify({text: `单次批量改档位最多支持 ${CRM_BATCH_LIMIT} 位客户，请分批提交`, kind: 'error'});
      return;
    }
    const commands: CrmActionCommand[] = [];
    const profileVersions: Record<string, number> = {};
    for (const customerId of customerIds) {
      commands.push({kind: 'update_profile', customerId, patch: {tier}});
      const v = crm.snapshot?.versions.profiles[customerId];
      if (v !== undefined) profileVersions[customerId] = v;
    }
    try {
      await crm.execute({
        opId: nextOpId(),
        expectedVersions: {profiles: profileVersions},
        commands,
      });
      notify(`已将 ${customerIds.length} 位客户设为 ${tier} 档`);
      clearSelection();
    } catch (err) {
      handleActionError(err, '批量修改档位失败，请刷新后重试');
    }
  }

  async function applyBatchArchive() {
    const customerIds = batchCustomerIds();
    if (!customerIds.length) return;
    if (customerIds.length > CRM_BATCH_LIMIT) {
      notify({text: `单次批量归档最多支持 ${CRM_BATCH_LIMIT} 位客户，请分批提交`, kind: 'error'});
      return;
    }
    const now = new Date().toISOString();
    const commands: CrmActionCommand[] = [];
    const profileVersions: Record<string, number> = {};
    for (const customerId of customerIds) {
      commands.push({kind: 'update_profile', customerId, patch: {archivedAt: now}});
      const v = crm.snapshot?.versions.profiles[customerId];
      if (v !== undefined) profileVersions[customerId] = v;
    }
    try {
      await crm.execute({
        opId: nextOpId(),
        expectedVersions: {profiles: profileVersions},
        commands,
      });
      notify(`已批量归档 ${customerIds.length} 位客户`);
      clearSelection();
    } catch (err) {
      handleActionError(err, '批量归档失败，请刷新后重试');
    }
  }

  return {
    drawerSaving,
    resolvingIds,
    pendingReplyIds,
    resolveCustomerReplies,
    closeDrawer,
    revertDrawer,
    saveDrawer,
    toggleDisable,
    moveOpportunityWithUndo,
    saveOpportunityCard,
    acceptOrderStageHint,
    archiveCustomerWithUndo,
    handleRestoreArchived,
    toggleCustomerTag,
    saveTagDefinition,
    applyBatchStage,
    applyBatchTier,
    applyBatchArchive,
  };
}
