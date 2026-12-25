import {useEffect, useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {Plus, Tag} from '@phosphor-icons/react';
import {useSession} from '../shared/Accounts';
import {isAbortError, useCrmSnapshot} from '../shared/crm-store';
import {usePresentationMode} from '../shared/presentation-mode';
import {guardCrmNotify} from '../shared/presentation-state';
import {ModulePendingBadge} from '../shared/ModulePendingBadge';
import {useRegisterBotContext, useShellChrome} from '../shared/shell-chrome';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useStore} from '../shared/store-context';
import {Btn, Empty, Modal} from '../shared/ui';
import {CustomerBoard} from './CustomerBoard';
import {CustomerDetailDrawer} from './CustomerDetailDrawer';
import {ArchivedCustomers, CustomerList, CustomerLogs} from './CustomerTables';
import {CustomerToolbar} from './CustomerToolbar';
import {FollowupModal, useFollowupDrafts} from './FollowupModal';
import {TagManagerModal} from './TagManagerModal';
import {useCustomerActions} from './useCustomerActions';
import {useCustomerDraft} from './useCustomerDraft';
import {useCustomerFilters} from './useCustomerFilters';

export function CustomerLibraryPage() {
  const {data, notify} = useStore();
  const {user} = useSession();
  const crmNotify = guardCrmNotify(notify);
  const navigate = useNavigate();
  const {clientMode, setClientMode} = usePresentationMode();
  const crm = useCrmSnapshot();
  const {snapshot, loading, error, refresh, migrate} = crm;

  const customers = data.customers ?? [];
  const profiles = snapshot?.profiles ?? [];
  const editor = useCustomerDraft(customers, profiles);
  const {
    drawerId, masterDraft, setMasterDraft, crmDraft, setCrmDraft,
    duplicate, setDuplicate, current, currentProfile, dirty, openDrawer, reset,
  } = editor;
  const filters = useCustomerFilters(data, snapshot);
  const {summaryMap, visibleProfiles, displayMode, tagsByCustomer, oppsByCustomer, clearUrlParams} = filters;
  const followup = useFollowupDrafts();
  const {pausedId, select: openLogComposer, clearAll: clearFollowups} = followup;
  const logOpen = followup.customerId !== null;
  const actions = useCustomerActions(editor, filters);
  const {
    closeDrawer, saveDrawer, handleRestoreArchived, archiveCustomerWithUndo,
    saveOpportunityCard, acceptOrderStageHint, toggleCustomerTag, saveTagDefinition,
  } = actions;

  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const {globalBotOpen, isCompactConcurrentViewport} = useShellChrome();

  useRegisterBotContext(
    !clientMode && current
      ? {
          scopeKey: `customer:${current.id}`,
          label: `当前客户 · ${current.name}`,
          kindLabel: '客户',
          summary: [currentProfile?.cityPort, currentProfile?.needs].filter(Boolean).join('；') || undefined,
        }
      : null,
  );

  // Concurrent yield rule (DESIGN.md section 4): auto-collapse clean CRM drawer when global 312px Bot opens at <=1440px.
  useEffect(() => {
    if (globalBotOpen && isCompactConcurrentViewport && drawerId && !dirty) {
      reset(null);
    }
  }, [globalBotOpen, isCompactConcurrentViewport, drawerId, dirty, reset]);

  // Entering clientMode immediately clears all CRM modals, drawers, drafts, and internal URL params.
  useEffect(() => {
    if (!clientMode) return;
    reset(null);
    clearFollowups();
    setTagManagerOpen(false);
    if (window.location.search) clearUrlParams();
  }, [clientMode]);

  async function handleRunMigration() {
    if (migrating) return;
    setMigrating(true);
    try {
      const res = await migrate(false);
      crmNotify(`已完成迁移校验：${res.summary.customers} 位客户，${res.summary.logs} 条记录`);
    } catch (err) {
      if (isAbortError(err)) return;
      crmNotify({
        text: err instanceof Error && err.message ? err.message : '迁移校验暂时失败，请稍后重试',
        kind: 'error',
      });
    } finally {
      setMigrating(false);
    }
  }

  if (clientMode) {
    return (
      <div className="page crm-page">
        <div className="page-heading crm-heading">
          <div>
            <h1>客户管理（已隐藏）</h1>
            <p>对外展示模式已开启，内部客户与跟进记录已隐藏。</p>
          </div>
          <div className="crm-head-actions">
            <Link className="btn" to="/records">查看订单与单证</Link>
            <Btn primary onClick={() => setClientMode(false)}>退出对外展示模式</Btn>
          </div>
        </div>
        <div className="ov-section">
          <div className="ov-empty-wrap">
            <Empty title="内部客户资料与跟进记录已保护">
              <p>退出展示模式后可恢复查看。</p>
              <div className="row-actions">
                <Link className="btn" to="/records">去查看单据</Link>
                <Btn primary onClick={() => setClientMode(false)}>退出对外展示模式</Btn>
              </div>
            </Empty>
          </div>
        </div>
      </div>
    );
  }

  const isAdmin = user.role === 'admin';
  const showMigrationHint = Boolean(snapshot && snapshot.migrated === false && isAdmin && customers.length > 0);
  const defaultFollowupCustomerId = pausedId ?? current?.id ?? visibleProfiles[0]?.customerId ?? '';

  return (
    <div className="page crm-page">
      <div className="page-heading crm-heading">
        <div>
          <h1>客户管理</h1>
        </div>
        <div className="crm-head-actions">
          {isAdmin && (
            <Btn quiet onClick={() => setTagManagerOpen(true)}>
              <Tag size={15} aria-hidden="true" />标签管理
            </Btn>
          )}
          <Btn onClick={() => openLogComposer(defaultFollowupCustomerId)}>
            {pausedId ? '继续提交暂存跟进' : '+ 记一笔跟进'}
          </Btn>
          <Btn primary onClick={() => void openDrawer('new')}>
            <Plus size={16} aria-hidden="true" />新建客户
          </Btn>
          <ModulePendingBadge module="crm" onNotify={crmNotify}/>
          <ShellRightPanelToggle placement="header"/>
        </div>
      </div>

      <CustomerToolbar
        filters={filters}
        actions={actions}
        showMigrationHint={showMigrationHint}
        migrating={migrating}
        onRunMigration={() => void handleRunMigration()}
      />

      {error && !snapshot ? (
        <div className="crm-table-shell">
          <div className="ov-empty-wrap">
            <Empty title="客户数据暂时无法加载">
              <p>{error}</p>
              <Btn primary onClick={() => void refresh()}>重新加载</Btn>
            </Empty>
          </div>
        </div>
      ) : loading && !snapshot ? (
        <div className="crm-table-shell">
          <div className="ov-empty-wrap" role="status">
            <p className="ov-muted-empty">正在读取客户与商机数据…</p>
          </div>
        </div>
      ) : snapshot ? (
        <>
          {displayMode === 'list' && (
            <CustomerList
              filters={filters}
              snapshot={snapshot}
              actions={actions}
              editor={editor}
              openLogComposer={openLogComposer}
            />
          )}
          {displayMode === 'kanban' && (
            <CustomerBoard
              filters={filters}
              snapshot={snapshot}
              actions={actions}
              openDrawer={openDrawer}
            />
          )}
          {displayMode === 'logs' && (
            <CustomerLogs
              filters={filters}
              snapshot={snapshot}
              openDrawer={openDrawer}
              openLogComposer={openLogComposer}
            />
          )}
          {displayMode === 'archived' && (
            <ArchivedCustomers
              filters={filters}
              openDrawer={openDrawer}
              handleRestoreArchived={handleRestoreArchived}
            />
          )}
        </>
      ) : null}

      {drawerId && masterDraft && crmDraft && (
        <div className="crm-drawer-backdrop" onClick={() => void closeDrawer()}>
          <aside className="crm-drawer" aria-label="客户完整档案与跟进抽屉" onClick={e => e.stopPropagation()}>
            <CustomerDetailDrawer
              masterDraft={masterDraft}
              setMasterDraft={setMasterDraft}
              crmDraft={crmDraft}
              setCrmDraft={setCrmDraft}
              isNew={drawerId === 'new'}
              customer={current}
              profile={currentProfile ? {...currentProfile, name: current?.name ?? '', disabled: Boolean(current?.disabled)} : undefined}
              opportunities={current ? (oppsByCustomer.get(current.id) ?? []) : []}
              customerTags={current ? (tagsByCustomer.get(current.id) ?? []) : []}
              catalog={filters.catalog}
              orderHint={current ? snapshot?.orderHintsByCustomer[current.id] : undefined}
              summary={current ? summaryMap.get(current.id) : undefined}
              dirty={dirty}
              saving={actions.drawerSaving}
              clientMode={clientMode}
              onClose={() => void closeDrawer()}
              onSave={() => void saveDrawer()}
              onRevert={actions.revertDrawer}
              onNewQuote={() => current && navigate(`/orders/new?customerId=${encodeURIComponent(current.id)}`)}
              onArchive={() => current && currentProfile && void archiveCustomerWithUndo({
                customerId: current.id,
                name: current.name,
                version: currentProfile.version,
              })}
              onRestore={() => current && currentProfile && void handleRestoreArchived({
                customerId: current.id,
                name: current.name,
                tier: currentProfile.tier,
                version: currentProfile.version,
              })}
              resolving={actions.resolvingIds.length > 0}
              onResolveReply={current && snapshot?.signalsByCustomer[current.id]?.pendingThreads.length
                ? () => void actions.resolveCustomerReplies([current.id]) : undefined}
              onAddLog={() => current && openLogComposer(current.id)}
              onToggleDisable={current ? () => void actions.toggleDisable() : undefined}
              onSaveOpportunity={(opp, isNewOpp) => saveOpportunityCard(opp, isNewOpp)}
              onAcceptOrderHint={(opp, stage) => current ? acceptOrderStageHint(opp, current.name, stage) : Promise.resolve()}
              onToggleTag={(tagId, linked) => current ? toggleCustomerTag(current.id, tagId, linked) : Promise.resolve()}
            />
          </aside>
        </div>
      )}

      {logOpen && <FollowupModal form={followup} notify={crmNotify} />}

      {tagManagerOpen && isAdmin && (
        <TagManagerModal
          catalog={filters.catalog}
          onSaveTag={saveTagDefinition}
          onClose={() => setTagManagerOpen(false)}
        />
      )}

      {duplicate && masterDraft && (
        <Modal
          title="已有同名客户"
          subtitle={`客户资料里已经有“${duplicate.name}”。同一个客户存两份容易选错。`}
          onClose={() => setDuplicate(null)}
        >
          <div className="modal-actions">
            <Btn onClick={() => drawerId === 'new' ? editor.reset(duplicate.id) : setDuplicate(null)}>
              {drawerId === 'new' ? '打开已有的' : '返回修改'}
            </Btn>
            <Btn primary onClick={() => void saveDrawer(true)}>仍然保存</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}
