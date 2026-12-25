import {useMemo, useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {
  ArrowsDownUp,
  CurrencyDollar,
  FileText,
  Handshake,
  MagnifyingGlass,
  Package,
  Plus,
  Receipt,
  Trash,
  X,
} from '@phosphor-icons/react';
import {useCompany} from '../shared/current-company';
import {formatCurrencyBuckets} from '../shared/currency-metrics';
import {orderPath, orderProducts, orderRecordView} from '../documents';
import {money, totals, type Quote} from '../domain';
import {usePresentationMode} from '../shared/presentation-mode';
import {ModulePendingBadge} from '../shared/ModulePendingBadge';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useStore} from '../shared/store-context';
import {Btn, Empty, IconBtn, Modal} from '../shared/ui';
import {useReorder} from './OrderForm';
import {stageNames} from './OrderStage';
import {orderStage, type Stage} from './stage';
import {
  companyOrders,
  filterOrders,
  filterOrdersByStage,
  readDateFilter,
  saveDateFilter,
  summarizeOrders,
  type DateFilter,
  type RecordStageFilter,
} from './records';

const orderTotal = (q: Quote) => {
  const t = totals(orderRecordView(q).schemes[0], q.currency);
  return t.invalid ? '' : `${money(t.total, q.currency)} ${q.currency}`;
};
const periods = {today: '今天', week: '本周', month: '本月', all: '全部'} as const;
const stageToneMap: Record<Stage, 'amber' | 'indigo' | 'emerald'> = {
  quote: 'amber',
  deal: 'indigo',
  shipping: 'emerald',
};

export function RecordsPage() {
  const {data, setData, notify} = useStore();
  const {company} = useCompany();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [removing, setRemoving] = useState<Quote | null>(null);
  const [dates, setDates] = useState(readDateFilter);
  const [oldest, setOldest] = useState(false);
  const [stageFilter, setStageFilter] = useState<RecordStageFilter>('all');
  const {clientMode} = usePresentationMode();
  const reorder = useReorder();

  const searching = !!search.trim();
  const invalidRange = dates.period === 'range' && !!dates.from && !!dates.to && dates.from > dates.to;

  const allCompanyOrders = useMemo(() => companyOrders(data.quotes, company.id), [data.quotes, company.id]);
  const orderIds = useMemo(
    () => new Set(data.quotes.filter(x => x.docType === 'order').map(x => x.id)),
    [data.quotes],
  );
  const scopedOrders = useMemo(
    () => filterOrders(allCompanyOrders, dates, search, oldest),
    [allCompanyOrders, dates, search, oldest],
  );
  const visibleOrders = useMemo(
    () => filterOrdersByStage(scopedOrders, stageFilter),
    [scopedOrders, stageFilter],
  );
  const scopeSummary = useMemo(() => summarizeOrders(scopedOrders), [scopedOrders]);
  const visibleSummary = useMemo(() => summarizeOrders(visibleOrders), [visibleOrders]);

  const changeDates = (next: DateFilter) => {
    setDates(next);
    saveDateFilter(next);
  };

  function remove(q: Quote) {
    setData(d => ({...d, quotes: d.quotes.filter(x => x.id !== q.id)}));
    setRemoving(null);
    notify(`已删除订单 ${q.number}`);
  }

  const stageCards = [
    {
      key: 'all' as const,
      label: '全部订单',
      tone: 'brand',
      Icon: Receipt,
      value: scopeSummary.total,
      rate: null,
    },
    {
      key: 'quote' as const,
      label: '报价阶段',
      tone: 'amber',
      Icon: FileText,
      value: scopeSummary.byStage.quote.count,
      rate: `占比 ${scopeSummary.byStage.quote.pct}%`,
    },
    {
      key: 'deal' as const,
      label: '成交阶段',
      tone: 'indigo',
      Icon: Handshake,
      value: scopeSummary.byStage.deal.count,
      rate: `占比 ${scopeSummary.byStage.deal.pct}%`,
    },
    {
      key: 'shipping' as const,
      label: '发货阶段',
      tone: 'emerald',
      Icon: Package,
      value: scopeSummary.byStage.shipping.count,
      rate: `占比 ${scopeSummary.byStage.shipping.pct}%`,
    },
  ];

  const emptyTitle =
    stageFilter !== 'all' && scopedOrders.length > 0
      ? `当前范围没有${stageNames[stageFilter]}阶段订单`
      : searching
        ? '没有找到订单'
        : dates.period === 'range'
          ? '这段时间没有订单'
          : dates.period === 'all'
            ? '还没有订单'
            : `${periods[dates.period]}还没有订单`;

  return (
    <div className="page records-page">
      <div className="page-heading records-heading">
        <div>
          <h1>订单记录</h1>
        </div>
        <div className="row-actions">
          <ModulePendingBadge module="orders" onNotify={notify}/>
          <Link className="btn primary" to="/orders/new">
            <Plus size={16} aria-hidden="true" />
            新建订单
          </Link>
          <ShellRightPanelToggle placement="header"/>
        </div>
      </div>

      <div className="rec-toolbar">
        <div className="rec-toolbar-left">
          <div className="rec-period-tabs" role="group" aria-label="快捷日期筛选">
            {(Object.keys(periods) as (keyof typeof periods)[]).map(period => (
              <button
                type="button"
                key={period}
                className={dates.period === period ? 'is-active' : ''}
                aria-pressed={dates.period === period}
                onClick={() => changeDates({...dates, period})}
              >
                {periods[period]}
              </button>
            ))}
          </div>

          <div className="rec-date-range">
            <input
              type="date"
              aria-label="开始日期"
              value={dates.from}
              onChange={e => changeDates({...dates, period: 'range', from: e.target.value})}
            />
            <span className="rec-date-sep" aria-hidden="true">至</span>
            <input
              type="date"
              aria-label="结束日期"
              value={dates.to}
              onChange={e => changeDates({...dates, period: 'range', to: e.target.value})}
            />
            {(dates.from || dates.to) && (
              <button
                type="button"
                className="rec-inline-clear"
                aria-label="清除日期范围"
                title="清除日期范围"
                onClick={() => changeDates({...dates, period: 'all', from: '', to: ''})}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <div className="rec-toolbar-right">
          <button type="button" className="btn rec-sort-btn" onClick={() => setOldest(v => !v)}>
            <ArrowsDownUp size={14} aria-hidden="true" />
            {oldest ? '旧的在前' : '新的在前'}
          </button>
          <label className="rec-search">
            <MagnifyingGlass size={15} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索订单"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="搜索订单号、客户、产品或备注名…"
            />
            {search && (
              <button
                type="button"
                className="rec-inline-clear"
                aria-label="清除搜索"
                title="清除搜索"
                onClick={() => setSearch('')}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </label>
        </div>
      </div>

      {(invalidRange || searching) && (
        <div className="rec-toolbar-feedback">
          {invalidRange && <p className="rec-toolbar-alert" role="alert">结束日期不能早于开始日期。</p>}
          {searching && <p className="rec-toolbar-status" role="status">正在搜索全部日期</p>}
        </div>
      )}

      <section className="rec-kpi-strip" aria-label="订单阶段与金额概览">
        {stageCards.map(({key, label, tone, Icon, value, rate}) => (
          <button
            key={key}
            type="button"
            className={`rec-kpi-card is-interactive${stageFilter === key ? ' is-active' : ''}`}
            aria-pressed={stageFilter === key}
            onClick={() => setStageFilter(key)}
          >
            <span className={`kpi-icon-badge is-${tone}`}>
              <Icon size={18} aria-hidden="true" />
            </span>
            <span className="rec-kpi-body">
              <span className="rec-kpi-label">{label}</span>
              <span className="rec-kpi-val-row">
                <strong className="rec-kpi-value">{value}</strong>
                {rate && <span className="rec-kpi-rate">{rate}</span>}
              </span>
            </span>
          </button>
        ))}

        <div className="rec-kpi-card is-summary">
          <span className="kpi-icon-badge is-sky">
            <CurrencyDollar size={18} aria-hidden="true" />
          </span>
          <span className="rec-kpi-body">
            <span className="rec-kpi-label">当前筛选总额</span>
            <strong className="rec-kpi-value rec-kpi-money">
              {visibleSummary.totals.length
                ? visibleSummary.totals.map((b, i) => (
                    <span key={b.currency} className="kpi-money-part">
                      {i > 0 && <span className="kpi-money-sep" aria-hidden="true">·</span>}
                      <span className="kpi-money-cur">{b.currency}</span>{' '}
                      <span className="kpi-money-amt">{b.amount}</span>
                    </span>
                  ))
                : '—'}
            </strong>
          </span>
        </div>
      </section>

      <section className="record-panel">
        {visibleOrders.length > 0 ? (
          <div className="table-overflow">
            <table className="rec-table">
              <thead>
                <tr>
                  <th scope="col">订单编号 / 备注</th>
                  <th scope="col">客户</th>
                  <th scope="col">阶段</th>
                  <th scope="col">产品摘要</th>
                  <th scope="col" className="rec-num">金额</th>
                  <th scope="col" className="rec-num">日期</th>
                  <th scope="col" className="rec-ops-col">操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleOrders.map(q => {
                  const stage = orderStage(q) ?? 'quote';
                  const products = orderProducts(q);
                  const amountText = orderTotal(q);
                  const copiedFrom = q.doc?.copiedFrom;
                  return (
                    <tr key={q.id}>
                      <td className="rec-order-cell">
                        <Link className="order-record-title rec-order-link" to={`${orderPath(q)}/buyer`}>
                          <strong className="rec-order-no" title={q.number}>{q.number}</strong>
                          {!clientMode && q.doc?.label && (
                            <span className="rec-label internal-only" title={q.doc.label}>
                              {q.doc.label}
                            </span>
                          )}
                        </Link>
                        {copiedFrom && (
                          <small className="rec-copied-from" title={`复制自 ${copiedFrom.number}`}>
                            {orderIds.has(copiedFrom.id) ? (
                              <Link to={`/orders/${copiedFrom.id}/buyer`}>复制自 {copiedFrom.number}</Link>
                            ) : (
                              <>复制自 {copiedFrom.number}</>
                            )}
                          </small>
                        )}
                      </td>
                      <td>
                        <span className="rec-customer" title={q.customer || '未填写客户'}>
                          {q.customer || '未填写客户'}
                        </span>
                      </td>
                      <td>
                        <span className={`crm-pill is-${stageToneMap[stage]}`}>{stageNames[stage]}</span>
                      </td>
                      <td>
                        <span className="rec-products" title={products || ''}>
                          {products || '—'}
                        </span>
                      </td>
                      <td className="rec-num">
                        <strong className="order-record-amount">{amountText || '—'}</strong>
                      </td>
                      <td className="rec-num">
                        <time className="rec-date" dateTime={q.date}>{q.date || '—'}</time>
                      </td>
                      <td className="rec-ops-col">
                        <div className="rec-row-ops">
                          <Link className="btn rec-op-btn" to={`${orderPath(q)}/buyer`}>打开</Link>
                          <Btn quiet className="rec-op-btn" onClick={() => reorder(q)}>再次下单</Btn>
                          <IconBtn label={`删除订单 ${q.number}`} onClick={() => setRemoving(q)}>
                            <Trash size={15} aria-hidden="true" />
                          </IconBtn>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={emptyTitle}>
            <div className="row-actions">
              <Btn primary onClick={() => navigate('/orders/new')}>
                <Plus size={16} aria-hidden="true" />
                新建订单
              </Btn>
              {stageFilter !== 'all' && (
                <Btn onClick={() => setStageFilter('all')}>查看全部阶段</Btn>
              )}
              {(searching || dates.period !== 'all') && (
                <Btn
                  onClick={() => {
                    setSearch('');
                    setStageFilter('all');
                    changeDates({...dates, period: 'all', from: '', to: ''});
                  }}
                >
                  查看全部
                </Btn>
              )}
            </div>
          </Empty>
        )}
        <div className="table-footer">
          <span>
            共 {visibleOrders.length} 张订单
            {stageFilter !== 'all' ? `（当前范围共 ${scopedOrders.length} 张）` : ''}
          </span>
          {visibleSummary.totals.length > 0 && (
            <strong className="rec-footer-total">{formatCurrencyBuckets(visibleSummary.totals)}</strong>
          )}
        </div>
      </section>

      {removing && (
        <Modal
          title={`删除订单 ${removing.number}？`}
          subtitle="删除后这张订单和它的五份单据都不能再打开。已经下载的 PDF 文件不受影响。"
          onClose={() => setRemoving(null)}
        >
          <div className="modal-actions">
            <Btn onClick={() => setRemoving(null)}>取消</Btn>
            <Btn danger onClick={() => remove(removing)}>删除</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}
