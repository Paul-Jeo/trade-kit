import {useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {MagnifyingGlass, Plus, Receipt, Trash} from '@phosphor-icons/react';
import {useCompany} from '../shared/current-company';
import {orderPath, orderProducts, orderRecordView} from '../documents';
import {money, totals, type Quote} from '../domain';
import {usePresentationMode} from '../shared/presentation-mode';
import {useStore} from '../shared/store-context';
import {Btn, Empty, IconBtn, Input, Modal} from '../shared/ui';
import {useReorder} from './OrderForm';
import {companyOrders, filterOrders, readDateFilter, saveDateFilter, type DateFilter} from './records';

const orderTotal = (q: Quote) => {
  const t = totals(orderRecordView(q).schemes[0], q.currency);
  return t.invalid ? '' : `${money(t.total, q.currency)} ${q.currency}`;
};
const periods = {today: '今天', week: '本周', month: '本月', all: '全部'} as const;

export function RecordsPage() {
  const {data, setData, notify} = useStore();
  const {company} = useCompany();
  const navigate = useNavigate();
  const [search, setSearch] = useState(''), [removing, setRemoving] = useState<Quote | null>(null);
  const [dates, setDates] = useState(readDateFilter), [oldest, setOldest] = useState(false);
  const searching = !!search.trim();
  const orders = filterOrders(companyOrders(data.quotes, company.id), dates, search, oldest);
  const {clientMode} = usePresentationMode();
  const changeDates = (next: DateFilter) => { setDates(next); saveDateFilter(next); };
  const reorder = useReorder();
  function remove(q: Quote) {
    setData(d => ({...d, quotes: d.quotes.filter(x => x.id !== q.id)}));
    setRemoving(null);
    notify(`已删除订单 ${q.number}`);
  }
  return <div className="page">
    <div className="page-heading"><div><h1>订单记录</h1></div></div>
    <section className="record-panel">
      <div className="record-date-toolbar">
        <div className="row-actions">
          {(Object.keys(periods) as (keyof typeof periods)[]).map(period => (
            <button type="button" key={period} className={`btn ${dates.period === period ? 'primary' : 'quiet'}`} aria-pressed={dates.period === period} onClick={() => changeDates({...dates, period})}>{periods[period]}</button>
          ))}
        </div>
        <div className="row-actions">
          <Input label="开始日期" type="date" value={dates.from} onChange={from => changeDates({...dates, period: 'range', from})}/>
          <Input label="结束日期" type="date" value={dates.to} onChange={to => changeDates({...dates, period: 'range', to})}/>
        </div>
        {dates.period === 'range' && dates.from && dates.to && dates.from > dates.to && <p role="alert">结束日期不能早于开始日期。</p>}
      </div>
      <div className="table-toolbar">
        <Btn quiet onClick={() => setOldest(!oldest)}>{oldest ? '旧的在前' : '新的在前'} ↕</Btn>
        <label className="search">
          <MagnifyingGlass size={18}/>
          <input aria-label="搜索订单" value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索订单号、客户、产品或备注名"/>
        </label>
      </div>
      {searching && <p className="order-note" role="status">正在搜索全部日期</p>}
      <ul className="order-records">{orders.map(q => {
        const products = orderProducts(q);
        return <li key={q.id}>
          <div className="order-record-content">
            <Link className="order-record-title" to={`${orderPath(q)}/buyer`}>
              <span className="file-icon"><Receipt size={22}/></span>
              <span>
                <span className="order-record-line">
                  <strong>{q.number}</strong>
                  {!clientMode && q.doc?.label && <span className="record-label internal-only" title={q.doc.label}>{q.doc.label}</span>}
                </span>
                <small className="order-record-buyer"><span title={q.customer || '未填写客户'}>{q.customer || '未填写客户'}</span><time dateTime={q.date}>· {q.date}</time></small>
                {products && <small className="muted" title={products}>{products}</small>}
              </span>
            </Link>
            {q.doc?.copiedFrom && <small className="order-source">
              {data.quotes.some(x => x.docType === 'order' && x.id === q.doc!.copiedFrom!.id)
                ? <Link to={`/orders/${q.doc.copiedFrom.id}/buyer`}>复制自 {q.doc.copiedFrom.number}</Link>
                : <>复制自 {q.doc.copiedFrom.number}</>}
            </small>}
          </div>
          <strong className="order-record-amount">{orderTotal(q)}</strong>
          <div className="row-actions">
            <Btn onClick={() => navigate(`${orderPath(q)}/buyer`)}>打开</Btn>
            <Btn quiet onClick={() => reorder(q)}>再次下单</Btn>
            <IconBtn label={`删除订单 ${q.number}`} onClick={() => setRemoving(q)}><Trash size={17}/></IconBtn>
          </div>
        </li>;
      })}</ul>
      {!orders.length && <Empty title={searching ? '没有找到订单' : dates.period === 'range' ? '这段时间没有订单' : dates.period === 'all' ? '还没有订单' : `${periods[dates.period]}还没有订单`}>
        <div className="row-actions">
          <Btn primary onClick={() => navigate('/orders/new')}><Plus size={18}/>新建订单</Btn>
          {(searching || dates.period !== 'all') && <Btn onClick={() => { setSearch(''); changeDates({...dates, period: 'all'}); }}>查看全部</Btn>}
        </div>
      </Empty>}
      <div className="table-footer">共 {orders.length} 张订单 · "再次下单"会复制产品和资料，生成新的编号</div>
    </section>
    {removing && <Modal title={`删除订单 ${removing.number}？`} subtitle="删除后这张订单和它的五份单据都不能再打开。已经下载的 PDF 文件不受影响。" onClose={() => setRemoving(null)}>
      <div className="modal-actions"><Btn onClick={() => setRemoving(null)}>取消</Btn><Btn danger onClick={() => remove(removing)}>删除</Btn></div>
    </Modal>}
  </div>;
}
