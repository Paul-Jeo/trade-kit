import {useRef} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {Plus} from '@phosphor-icons/react';
import {useStore} from './store-context';
import {Btn, Empty, Modal} from './ui';
import {usePresentationMode} from './presentation-mode';
import {logsForCustomer} from './crm/logs';
import {formatSyncTime} from './crm/feishu-client';
import {useFeishuSync} from './crm/useFeishuSync';
import {useFeishuWrites} from './crm/useFeishuWrites';
import {useCustomerDraft} from './crm/useCustomerDraft';
import {useCustomerActions} from './crm/useCustomerActions';
import {useCustomerFilters} from './crm/useCustomerFilters';
import {useFollowupDrafts, FollowupModal} from './crm/FollowupModal';
import {CustomerDetailDrawer} from './crm/CustomerDetailDrawer';
import {CustomerToolbar} from './crm/CustomerToolbar';
import {CustomerList, CustomerLogs, ArchivedCustomers} from './crm/CustomerTables';
import {CustomerBoard} from './crm/CustomerBoard';

export function CustomerLibraryPage() {
  const {data} = useStore();
  const navigate = useNavigate();
  const {clientMode, setClientMode} = usePresentationMode();
  const customers = data.customers ?? [];
  const crmLogs = data.crmLogs ?? [];
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editor = useCustomerDraft(customers);
  const {drawerId, draft, setDraft, duplicate, setDuplicate, current, dirty, openDrawer} = editor;
  const filters = useCustomerFilters(data);
  const {stats, summaryMap, visibleCustomers, displayMode} = filters;
  const followup = useFollowupDrafts();
  const {pausedId, select: openLogComposer} = followup;
  const logOpen = followup.customerId !== null;
  const pull = useFeishuSync(clientMode, {editingId: dirty ? drawerId : null, paused: logOpen || !!drawerId});
  const {notify, meta: feishuMeta, syncing, refresh, importFile} = pull;
  const sync = useFeishuWrites(customers, notify, pull.remember);
  const actions = useCustomerActions(editor, filters, pull, sync.pushUpdatesToFeishu);
  const {closeDrawer, saveDrawer, handleRestoreArchived} = actions;

  if (clientMode) {
    return (
      <div className="page crm-page">
        <div className="page-heading crm-heading">
          <div>
            <h1>客户 CRM（已隐藏）</h1>
            <p>对外展示模式已开启：内部客户分级、销售阶段、内部备注与跟进记录已自动屏蔽，避免向外部客户泄露。</p>
          </div>
          <div className="crm-head-actions">
            <Link className="btn" to="/records">查看订单与单证</Link>
            <Btn primary onClick={() => setClientMode(false)}>退出对外展示模式</Btn>
          </div>
        </div>
        <div className="ov-section">
          <div className="ov-empty-wrap">
            <Empty title="内部客户资料与跟进记录已保护">
              <p>向客户展示完单据后，点击「退出对外展示模式」即可恢复全部 CRM 视图。</p>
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

  return (
    <div className="page crm-page">
      <div className="page-heading crm-heading">
        <div>
          <h1>客户 CRM</h1>
          <p>
            活跃客户 {stats.totalActive} 位 · 刚回必回 {stats.mustReply} · 今日到期 {stats.dueFollowup} · A 档重点 {stats.tierA} · 已归档 {stats.archived}
            {feishuMeta && (
              <>
                {' · '}
                {feishuMeta.live
                  ? `飞书实时已连（${formatSyncTime(feishuMeta.fetchedAt)}）`
                  : `本地飞书档案（${formatSyncTime(feishuMeta.fetchedAt) || '离线'}）`}
              </>
            )}
          </p>
        </div>
        <div className="crm-head-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={e => { void importFile(e.target.files?.[0]); e.target.value = ''; }}
          />
          <Btn quiet disabled={syncing} onClick={() => void refresh()}>
            {syncing ? '正在连飞书…' : '更新飞书客户'}
          </Btn>
          <Btn quiet onClick={() => fileInputRef.current?.click()}>导入客户文件</Btn>
          <Btn onClick={() => openLogComposer(pausedId ?? current?.id ?? visibleCustomers[0]?.id ?? '')}>
            {pausedId ? '继续提交暂存跟进' : '+ 记一笔跟进'}
          </Btn>
          <Btn primary onClick={() => void openDrawer('new')}><Plus size={16} aria-hidden />新建客户</Btn>
        </div>
      </div>

      <CustomerToolbar filters={filters} actions={actions} sync={sync} logCount={crmLogs.length} />
      {displayMode === 'list' && <CustomerList filters={filters} editor={editor} pendingCustomerIds={sync.pendingCustomerIds} />}
      {displayMode === 'kanban' && (
        <CustomerBoard filters={filters} actions={actions} customers={customers} openDrawer={openDrawer} />
      )}
      {displayMode === 'logs' && (
        <CustomerLogs customers={customers} crmLogs={crmLogs} openDrawer={openDrawer} openLogComposer={openLogComposer} />
      )}
      {displayMode === 'archived' && (
        <ArchivedCustomers visibleCustomers={visibleCustomers} sync={sync}
          openDrawer={openDrawer} handleRestoreArchived={handleRestoreArchived} />
      )}

      {drawerId && draft && !pausedId && (
        <div className="crm-drawer-backdrop" onClick={() => void closeDrawer()}>
          <aside className="crm-drawer" aria-label="客户完整档案与跟进抽屉" onClick={e => e.stopPropagation()}>
            <CustomerDetailDrawer
              draft={draft} setDraft={setDraft} isNew={drawerId === 'new'} customer={current} dirty={dirty} clientMode={clientMode}
              summary={current ? summaryMap.get(current.id) : undefined}
              logs={current ? logsForCustomer(crmLogs, current, customers) : []}
              onClose={closeDrawer} onSave={saveDrawer} onRevert={actions.revertDrawer}
              onNewQuote={() => current && navigate(`/orders/new?customerId=${encodeURIComponent(current.id)}`)}
              onRestore={() => current && handleRestoreArchived(current)}
              onAddLog={() => current && openLogComposer(current.id)}
              onToggleDisable={current && actions.toggleDisable}
            />
          </aside>
        </div>
      )}

      {logOpen && <FollowupModal form={followup} pushUpdatesToFeishu={sync.pushUpdatesToFeishu} notify={notify} />}

      {duplicate && draft && (
        <Modal title="已有同名客户" subtitle={`客户资料里已经有“${duplicate.name}”。同一个客户存两份容易选错。`} onClose={() => setDuplicate(null)}>
          <div className="modal-actions">
            <Btn onClick={() => drawerId === 'new' ? editor.reset(duplicate.id) : setDuplicate(null)}>
              {drawerId === 'new' ? '打开已有的' : '返回修改'}
            </Btn>
            <Btn primary onClick={() => saveDrawer(true)}>仍然保存</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}
