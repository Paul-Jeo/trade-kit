import {useCallback, useEffect, useMemo, useState} from 'react';
import {Link, useNavigate, useParams} from 'react-router-dom';
import {
  ArrowLeft,
  ArrowSquareOut,
  ArrowsClockwise,
  ChatCircleText,
  CheckCircle,
  Clock,
  FileText,
  Info,
  Quotes,
  Warning,
  WarningCircle,
} from '@phosphor-icons/react';
import type {BotOrderPrefillProposal} from '../bot-types';
import {findCompany, upgradeCompanyWorkspace} from '../companies';
import {currencyNames, docTypeNames} from '../domain';
import {useSession} from '../shared/Accounts';
import {
  BotsRequestError,
  applyOrderPrefillWorkspace,
  fetchBotPrefill,
  fetchLatestWorkspaceState,
} from '../shared/bots-client';
import {useStore} from '../shared/store-context';
import {Btn, Empty} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  describeBotPlatform,
  describeBotRunState,
  describeUncoveredScopeItem,
  formatShanghaiDateTime,
} from './bots-layout';
import {
  availablePrefillTemplates,
  buildOrderFromPrefill,
  formatPrefillRemainingTtl,
  prependPrefillOrder,
  resolveExistingPrefillOrderId,
} from './order-prefill-builder';

function threadChatUrl(platform: BotOrderPrefillProposal['platform'], threadId: string): string {
  return `/chat?platform=${encodeURIComponent(platform)}&thread=${encodeURIComponent(threadId)}`;
}

function pillClass(tone: 'ok' | 'warn' | 'danger' | 'muted'): string {
  if (tone === 'ok') return 'st-status-pill is-ok';
  if (tone === 'warn') return 'st-status-pill is-warn';
  if (tone === 'danger') return 'st-status-pill is-danger';
  return 'st-status-pill is-muted';
}

export function OrderPrefillReview() {
  const {runId = ''} = useParams();
  const navigate = useNavigate();
  const {user} = useSession();
  const {data, saveState, flush, syncAppliedOrder, syncExternalWorkspace, notify} = useStore();

  const [proposal, setProposal] = useState<BotOrderPrefillProposal | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [confirmedIds, setConfirmedIds] = useState<Set<string>>(() => new Set());
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [applying, setApplying] = useState(false);
  const [refreshingState, setRefreshingState] = useState(false);
  const [applyError, setApplyError] = useState('');
  const [versionConflict, setVersionConflict] = useState(false);
  const [conflictAppliedQuoteId, setConflictAppliedQuoteId] = useState<string | null>(null);
  const [openingOrder, setOpeningOrder] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const loadProposal = useCallback(
    async (signal?: AbortSignal, preserveDraft = false) => {
      const cleanId = runId.trim();
      if (!cleanId) {
        setProposal(null);
        setLoading(false);
        setLoadError('缺少单证预填编号，请从 Bots 页面重新进入。');
        return;
      }
      setLoading(true);
      setLoadError('');
      try {
        const next = await fetchBotPrefill(cleanId, signal);
        if (signal?.aborted) return;
        setProposal(next);
        if (!preserveDraft) {
          setConfirmedIds(new Set(next.payload?.items.map(item => item.id)));
          setApplyError('');
          setVersionConflict(false);
          setConflictAppliedQuoteId(null);
        }
        return true;
      } catch (err) {
        if (signal?.aborted) return;
        setLoadError(
          readableError(err instanceof Error ? err.message : '', '暂时无法读取该单证预填提案，请重试。'),
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [runId],
  );

  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void loadProposal(controller.signal, false);
    return () => controller.abort();
  }, [loadProposal, user.id, refresh]);

  const pending = proposal?.runId === runId && ['queued', 'leased', 'waiting_device', 'retry_wait'].includes(proposal.state);
  useEffect(() => {
    if (!pending || loading || loadError) return;
    const timer = setTimeout(() => setRefresh(n => n + 1), 2500);
    return () => clearTimeout(timer);
  }, [pending, loading, loadError]);

  const appliedId = proposal?.runId === runId ? proposal.appliedQuoteId : null;
  useEffect(() => {
    if (!appliedId) return;
    let active = true;
    setLoadError('');
    void (async () => {
      const outcome = await syncAppliedOrder(appliedId);
      if (!active) return;
      if (outcome === 'failed') {
        setLoadError('订单已生成，暂时读不到最新内容，请刷新状态重试。');
        return;
      }
      if (outcome === 'dirty_blocked') {
        setLoadError('订单已生成，请保存当前修改后重试打开。');
        return;
      }
      navigate(`/orders/${encodeURIComponent(appliedId)}/preview`, {replace: true});
    })().catch(() => { if (active) setLoadError('暂时无法打开订单，请重试。'); });
    return () => { active = false; };
  }, [appliedId, proposal]);

  const upgradedData = useMemo(() => upgradeCompanyWorkspace(data), [data]);
  const targetCompanyId = proposal?.companyId ?? '';
  const targetCompany = useMemo(
    () => (targetCompanyId ? findCompany(upgradedData, targetCompanyId) : undefined),
    [upgradedData, targetCompanyId],
  );

  const templates = useMemo(
    () => (targetCompanyId ? availablePrefillTemplates(upgradedData, targetCompanyId, user.role) : []),
    [upgradedData, targetCompanyId, user.role],
  );

  useEffect(() => {
    if (!templates.length) {
      setSelectedTemplateId('');
      return;
    }
    setSelectedTemplateId(prev => {
      if (prev && templates.some(t => t.id === prev)) return prev;
      const preferred = targetCompany?.defaultTemplateId;
      if (preferred && templates.some(t => t.id === preferred)) return preferred;
      return templates[0].id;
    });
  }, [templates, targetCompany?.defaultTemplateId]);

  const existingOrderId = useMemo(() => {
    if (conflictAppliedQuoteId) return conflictAppliedQuoteId;
    if (!proposal) return null;
    return resolveExistingPrefillOrderId(data, proposal);
  }, [conflictAppliedQuoteId, data, proposal]);

  const ttl = useMemo(
    () => formatPrefillRemainingTtl(proposal?.expiresAt, Boolean(proposal?.expired), nowMs),
    [proposal?.expiresAt, proposal?.expired, nowMs],
  );

  const preview = useMemo(() => {
    if (!proposal) return null;
    return buildOrderFromPrefill({
      proposal: {...proposal, expired: proposal.expired || ttl.isExpired},
      workspaceData: upgradedData,
      companyId: proposal.companyId,
      templateId: selectedTemplateId || undefined,
      confirmedItemIds: confirmedIds,
      role: user.role,
    });
  }, [proposal, ttl.isExpired, upgradedData, selectedTemplateId, confirmedIds, user.role]);

  const toggleConfirmedItem = (itemId: string) => {
    setConfirmedIds(prev => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const handleOpenExistingOrder = async (orderId: string) => {
    if (openingOrder) return;
    setOpeningOrder(true);
    setApplyError('');
    try {
      const outcome = await syncAppliedOrder(orderId);
      if (outcome === 'failed' || outcome === 'dirty_blocked') {
        setApplyError(outcome === 'failed' ? '暂时读不到最新订单，请重试打开。' : '请保存当前修改后重试打开。');
        return;
      }
      navigate(`/orders/${encodeURIComponent(orderId)}/preview`);
    } finally {
      setOpeningOrder(false);
    }
  };

  const handleRefreshAfterConflict = async () => {
    if (refreshingState) return;
    setRefreshingState(true);
    try {
      const outcome = await syncExternalWorkspace();
      if (outcome === 'failed' || outcome === 'dirty_blocked') {
        setApplyError(outcome === 'failed' ? '未能刷新最新状态，请重试。' : '请保存当前修改后重试刷新。');
        return;
      }
      if (!await loadProposal(undefined, true)) return;
      setVersionConflict(false);
      setApplyError('');
      notify({text: '已同步最新工作区状态，你的勾选和模板选择已保留', kind: 'info'});
    } catch (err) {
      setApplyError(
        readableError(err instanceof Error ? err.message : '', '未能刷新最新状态，请稍后再试。'),
      );
    } finally {
      setRefreshingState(false);
    }
  };

  const handleApplyPrefill = async () => {
    if (!proposal || applying || existingOrderId) return;
    setApplyError('');
    setVersionConflict(false);

    if (saveState === '保存已暂停' || saveState === '读取失败') {
      setApplyError('当前工作区存在未处理的保存冲突或读取异常，请先处理顶部提示后再应用预填。');
      return;
    }

    setApplying(true);
    try {
      const flushed = await flush();
      if (!flushed) {
        setApplyError('本地尚有未保存的修改未能完成保存，请先处理后再应用预填，以免丢失已有改动。');
        return;
      }

      const latest = await fetchLatestWorkspaceState();
      if (!latest.data) {
        setApplyError('工作区尚未初始化，请先在首页完成初始化后再应用单证预填。');
        return;
      }

      const alreadyCreated = latest.data.quotes.find(
        q => q.id === proposal.reservedQuoteId && q.docType === 'order',
      );
      if (alreadyCreated) {
        setConflictAppliedQuoteId(alreadyCreated.id);
        await handleOpenExistingOrder(alreadyCreated.id);
        return;
      }

      const built = buildOrderFromPrefill({
        proposal: {...proposal, expired: proposal.expired || ttl.isExpired},
        workspaceData: latest.data,
        companyId: proposal.companyId,
        templateId: selectedTemplateId || undefined,
        confirmedItemIds: confirmedIds,
        role: user.role,
      });

      if (!built.ok || !built.order) {
        if (built.existingOrderId) {
          setConflictAppliedQuoteId(built.existingOrderId);
        }
        setApplyError(built.blockedReason || '当前预填无法应用，请核对页面提示后重试。');
        return;
      }

      const nextData = prependPrefillOrder(latest.data, built.order);
      await applyOrderPrefillWorkspace({
        baseRevision: latest.revision,
        data: nextData,
        prefillRunId: proposal.runId,
      });

      setConflictAppliedQuoteId(built.order.id);
      await handleOpenExistingOrder(built.order.id);
    } catch (err) {
      if (err instanceof BotsRequestError && err.status === 409) {
        if (err.appliedQuoteId) {
          setConflictAppliedQuoteId(err.appliedQuoteId);
          setApplyError('该预填提案已在其他设备生成订单，请直接打开已有订单，无需重复创建。');
        } else {
          setVersionConflict(true);
          setApplyError(
            '工作区刚刚有新版本，已保留你的勾选和模板选择。请先点击「刷新最新状态」后再确认应用。',
          );
        }
      } else {
        setApplyError(
          readableError(err instanceof Error ? err.message : '', '未能创建订单，请检查网络后重试。'),
        );
      }
    } finally {
      setApplying(false);
    }
  };

  const payload = proposal?.payload ?? null;
  const runStateMeta = proposal ? describeBotRunState(proposal.state) : null;
  const uncoveredNotes = useMemo(
    () => (payload?.uncoveredScope ?? []).map(describeUncoveredScopeItem).filter(Boolean),
    [payload?.uncoveredScope],
  );
  const currencyLabel = payload?.currency
    ? currencyNames[payload.currency.trim().toUpperCase()] ?? payload.currency.trim()
    : '未识别';

  const isTerminalBlocked = Boolean(
    proposal &&
    !existingOrderId &&
    (proposal.expired ||
      ttl.isExpired ||
      !payload ||
      (proposal.state !== 'completed' && proposal.state !== 'needs_review')),
  );

  if (pending || appliedId) return <div className="page prefill-review-page">
    <section className="panel prefill-guard-card">
      <h1 role="status">{appliedId ? '正在打开订单…' : '正在生成单证…'}</h1>
      {loadError && <p role="alert">{loadError}</p>}
      <Btn disabled={loading} onClick={() => setRefresh(n => n + 1)}>刷新状态</Btn>
    </section>
  </div>;

  return (
    <div className="page prefill-review-page">
      <header className="prefill-review-head">
        <div className="prefill-review-head-top">
          <Link className="bot-back-btn" to="/bots">
            <ArrowLeft size={14} weight="regular" aria-hidden="true"/>
            <span>返回 Bots</span>
          </Link>
          <div className="prefill-review-badges">
            {proposal?.state === 'completed' && !ttl.isExpired && (
              <span className="st-status-pill is-ok">
                {proposal.sourceLabel || '已完成'}
              </span>
            )}
            {existingOrderId ? (
              <span className="st-status-pill is-ok">已生成订单</span>
            ) : proposal ? (
              <span className={pillClass(ttl.isExpired ? 'danger' : ttl.isUrgent ? 'warn' : 'muted')}>
                <Clock size={12} weight="regular" aria-hidden="true"/>
                <span>{ttl.label}</span>
              </span>
            ) : null}
          </div>
        </div>

        <div className="prefill-review-title-row">
          <span className="bot-row-icon is-lg" aria-hidden="true">
            <FileText size={20} weight="regular"/>
          </span>
          <div className="prefill-review-titles">
            <h1>单证预填核对</h1>
            <p>
              确认后按所选模板新建草稿订单，默认包含全部商品。
            </p>
          </div>
          {proposal?.threadId && (
            <Link className="btn quiet" to={threadChatUrl(proposal.platform, proposal.threadId)}>
              <ChatCircleText size={14} weight="regular" aria-hidden="true"/>
              <span>打开原单聊</span>
            </Link>
          )}
        </div>
      </header>

      {loading && !proposal ? (
        <div className="bots-loading-box" role="status">正在读取单证预填核对内容…</div>
      ) : loadError ? (
        <section className="panel prefill-guard-card">
          <div className="bot-alert" role="alert">
            <WarningCircle size={16} weight="regular" className="bot-icon-danger" aria-hidden="true"/>
            <span>{loadError}</span>
            <Btn onClick={() => void loadProposal(undefined, proposal?.runId === runId)}>
              <ArrowsClockwise size={14} weight="regular" aria-hidden="true"/>
              <span>重试</span>
            </Btn>
          </div>
          <div className="prefill-guard-actions">
            <Link className="btn" to="/bots">返回 Bots</Link>
          </div>
        </section>
      ) : !proposal ? (
        <Empty title="没有找到这份单证预填提案">
          <Link className="btn primary" to="/bots">返回 Bots</Link>
        </Empty>
      ) : (
        <>
          <section className="panel prefill-meta-strip" aria-label="提案基本信息">
            <div className="prefill-meta-item">
              <span className="prefill-meta-label">客户</span>
              <strong className="bots-plain-text">{proposal.customerName || '未关联客户'}</strong>
            </div>
            <div className="prefill-meta-item">
              <span className="prefill-meta-label">卖方公司</span>
              <strong className="bots-plain-text">{targetCompany?.name || proposal.companyId || '未指定'}</strong>
            </div>
            <div className="prefill-meta-item">
              <span className="prefill-meta-label">来源单聊</span>
              <strong className="bots-plain-text">
                {describeBotPlatform(proposal.platform)} · {proposal.peerName || '客户单聊'}
              </strong>
            </div>
            <div className="prefill-meta-item">
              <span className="prefill-meta-label">生成时间</span>
              <strong className="bot-tabular">{formatShanghaiDateTime(proposal.createdAt)}</strong>
            </div>
          </section>

          {existingOrderId && (
            <section className="panel prefill-guard-card" role="status">
              <div className="prefill-guard-head">
                <CheckCircle size={18} weight="regular" className="bot-icon-ok" aria-hidden="true"/>
                <div>
                  <h2>该提案已生成订单</h2>
                  <p>
                    {conflictAppliedQuoteId
                      ? '该预填提案已在其他设备或当前工作区生成订单，可直接打开原订单继续编辑，不会重复创建。'
                      : '此提案对应的订单已经存在于工作区，请直接打开已有订单核对与补充。'}
                  </p>
                </div>
              </div>
              {applyError && <p role="alert">{applyError}</p>}
              <div className="prefill-guard-actions">
                <Btn
                  primary
                  disabled={openingOrder}
                  onClick={() => void handleOpenExistingOrder(existingOrderId)}
                >
                  <ArrowSquareOut size={14} weight="regular" aria-hidden="true"/>
                  <span>{openingOrder ? '正在打开…' : '打开已有订单'}</span>
                </Btn>
                <Link className="btn quiet" to="/bots">返回 Bots</Link>
              </div>
            </section>
          )}

          {isTerminalBlocked && (
            <section className="panel prefill-guard-card" role="alert">
              <div className="prefill-guard-head">
                <WarningCircle size={18} weight="regular" className="bot-icon-danger" aria-hidden="true"/>
                <div>
                  <h2>
                    {proposal.expired || ttl.isExpired
                      ? '该单证预填提案已过期'
                      : `预填状态：${runStateMeta?.label ?? '暂不可用'}`}
                  </h2>
                  <p className="bots-plain-text">
                    {proposal.expired || ttl.isExpired
                      ? '单证预填提案仅保留 24 小时，过期后不可再直接生成订单；如需建单请回到原单聊重新生成。'
                      : proposal.terminalReason || '该预填尚未完成提取或未能通过核验，暂时不可应用。'}
                  </p>
                </div>
              </div>
              <div className="prefill-guard-actions">
                <Link className="btn" to="/bots">返回 Bots</Link>
                {proposal.threadId && (
                  <Link className="btn quiet" to={threadChatUrl(proposal.platform, proposal.threadId)}>
                    <ChatCircleText size={14} weight="regular" aria-hidden="true"/>
                    <span>打开原单聊</span>
                  </Link>
                )}
              </div>
            </section>
          )}

          {payload && (
            <>
              {(payload.currencyConflict || preview?.blockCode === 'unsupported_currency') && (
                <div className="bot-alert" role="alert">
                  <WarningCircle size={16} weight="regular" className="bot-icon-danger" aria-hidden="true"/>
                  <span className="bots-plain-text">
                    {preview?.blockedReason || `检测到币种冲突：${payload.currencyConflict}`}
                  </span>
                </div>
              )}

              <section className="panel prefill-section" aria-label="商品与单价核对">
                <div className="prefill-section-head">
                  <div>
                    <h2>商品明细核对</h2>
                    <p>
                      默认全部商品进入五联单。取消勾选的商品只在报价单展示。
                    </p>
                  </div>
                  <div className="prefill-count-chips bot-tabular">
                    <span className="bot-meta-chip">共 {payload.items.length} 行</span>
                    <span className="bot-meta-chip">仅报价 {payload.items.length - confirmedIds.size} 行</span>
                    <span className="bot-meta-chip">纳入 PI {confirmedIds.size} 行</span>
                  </div>
                </div>

                <div className="prefill-table-wrap">
                  <table className="prefill-table">
                    <thead>
                      <tr>
                        <th className="prefill-col-check">纳入成交单（PI）</th>
                        <th>品名 / 型号</th>
                        <th>规格</th>
                        <th className="prefill-col-num">数量</th>
                        <th>单位</th>
                        <th className="prefill-col-num">单价</th>
                        <th>原文逐字引用</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payload.items.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="prefill-empty-cell">
                            未从对话中提取到商品明细行
                          </td>
                        </tr>
                      ) : (
                        payload.items.map(item => {
                          const checked = confirmedIds.has(item.id);
                          const disabledCheck = Boolean(existingOrderId || isTerminalBlocked);
                          return (
                            <tr key={item.id} className={checked ? 'is-confirmed' : undefined}>
                              <td className="prefill-col-check">
                                <label className="prefill-check-label">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={disabledCheck}
                                    onChange={() => toggleConfirmedItem(item.id)}
                                  />
                                  <span>{checked ? '纳入 PI' : '仅报价'}</span>
                                </label>
                              </td>
                              <td>
                                <div className="prefill-item-name bots-plain-text">
                                  {item.name.trim() || '未识别品名'}
                                </div>
                                {item.skuOrModel.trim() && (
                                  <div className="prefill-item-sku bot-mono">{item.skuOrModel.trim()}</div>
                                )}
                              </td>
                              <td className="bots-plain-text">{item.spec.trim() || '—'}</td>
                              <td className="prefill-col-num bot-tabular">
                                {item.quantity.trim() ? (
                                  item.quantity.trim()
                                ) : (
                                  <span className="st-status-pill is-warn">待补充</span>
                                )}
                              </td>
                              <td>
                                {item.unit.trim() ? (
                                  <span className="bots-plain-text">{item.unit.trim()}</span>
                                ) : (
                                  <span className="st-status-pill is-muted">待确认</span>
                                )}
                              </td>
                              <td className="prefill-col-num">
                                {item.unitPrice.trim() ? (
                                  <span className="bot-tabular">{item.unitPrice.trim()}</span>
                                ) : (
                                  <span className="st-status-pill is-warn">缺单价</span>
                                )}
                                {item.priceConflict && item.priceConflict.trim() && (
                                  <div className="prefill-price-conflict" role="note">
                                    <Warning size={13} weight="regular" aria-hidden="true"/>
                                    <span className="bots-plain-text">{item.priceConflict.trim()}</span>
                                  </div>
                                )}
                              </td>
                              <td>
                                <blockquote className="prefill-quote-cell">
                                  <Quotes size={13} weight="regular" className="bots-quote-icon" aria-hidden="true"/>
                                  <span className="bots-plain-text">{item.quote}</span>
                                </blockquote>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="panel prefill-section" aria-label="交易条款与缺失项">
                <h2>交易条款与待确认项</h2>
                <div className="prefill-terms-grid">
                  <div className={`prefill-term-card${payload.currencyConflict ? ' is-danger' : ''}`}>
                    <span className="prefill-meta-label">币种</span>
                    <strong className="bots-plain-text">{currencyLabel}</strong>
                    {payload.currencyConflict && (
                      <span className="prefill-term-warn bots-plain-text">{payload.currencyConflict}</span>
                    )}
                  </div>
                  <div className="prefill-term-card">
                    <span className="prefill-meta-label">贸易术语</span>
                    <strong className="bots-plain-text">{payload.incoterm.trim() || '待确认（沿用模板）'}</strong>
                  </div>
                  <div className="prefill-term-card">
                    <span className="prefill-meta-label">付款方式</span>
                    <strong className="bots-plain-text">{payload.payment.trim() || '待确认（沿用模板）'}</strong>
                  </div>
                  <div className="prefill-term-card">
                    <span className="prefill-meta-label">交期</span>
                    <strong className="bots-plain-text">{payload.leadTime.trim() || '待确认（沿用模板）'}</strong>
                  </div>
                  <div className="prefill-term-card">
                    <span className="prefill-meta-label">运费</span>
                    <strong className="bots-plain-text">{payload.freight.trim() || '待确认（保持留空）'}</strong>
                  </div>
                  <div className="prefill-term-card">
                    <span className="prefill-meta-label">折扣</span>
                    <strong className="bots-plain-text">{payload.discount.trim() || '待确认（保持留空）'}</strong>
                  </div>
                </div>

                {payload.notes.trim() && (
                  <div className="prefill-note-box">
                    <span className="prefill-meta-label">对话补充说明</span>
                    <p className="bots-plain-text">{payload.notes.trim()}</p>
                  </div>
                )}

                {payload.missingInfo.length > 0 && (
                  <div className="prefill-warn-block" role="note">
                    <div className="prefill-warn-title">
                      <Warning size={15} weight="regular" className="bot-icon-warn" aria-hidden="true"/>
                      <strong>对话中未明确的信息（请在建单后核对补齐）</strong>
                    </div>
                    <ul className="prefill-bullet-list">
                      {payload.missingInfo.map((item, idx) => (
                        <li key={`miss-${idx}`} className="bots-plain-text">{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {preview && preview.unconfirmedFields.length > 0 && (
                  <div className="prefill-info-block" role="note">
                    <div className="prefill-warn-title">
                      <Info size={15} weight="regular" aria-hidden="true"/>
                      <strong>以下未知项目保持留空或沿用模板默认，未由模型代填</strong>
                    </div>
                    <ul className="prefill-bullet-list">
                      {preview.unconfirmedFields.map((item, idx) => (
                        <li key={`unconfirmed-${idx}`} className="bots-plain-text">{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {uncoveredNotes.length > 0 && (
                  <div className="bots-uncovered-box" role="note">
                    <Info size={14} weight="regular" aria-hidden="true"/>
                    <div className="bots-uncovered-copy">
                      {uncoveredNotes.map(note => (
                        <span key={note}>{note}</span>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              {!existingOrderId && !isTerminalBlocked && (
                <section className="panel prefill-footer-panel" aria-label="模板选择与金额核对">
                  <div className="prefill-footer-top">
                    <div className="prefill-template-picker">
                      <label htmlFor="prefill-template-select" className="prefill-meta-label">
                        新订单所用模板（仅限本公司可用模板）
                      </label>
                      {templates.length > 0 ? (
                        <select
                          id="prefill-template-select"
                          value={selectedTemplateId}
                          disabled={applying || templates.length === 1}
                          onChange={e => setSelectedTemplateId(e.target.value)}
                        >
                          {templates.map(tpl => (
                            <option key={tpl.id} value={tpl.id}>
                              {tpl.name}
                              {tpl.id === targetCompany?.defaultTemplateId ? '（默认）' : ''}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="bot-alert" role="alert">
                          <WarningCircle size={15} weight="regular" className="bot-icon-danger" aria-hidden="true"/>
                          <span>该公司当前没有可用的未停用模板，无法创建新订单。</span>
                        </div>
                      )}
                    </div>

                    <div className="prefill-totals-strip bot-tabular">
                      <div className="prefill-total-box">
                        <span className="prefill-meta-label">报价单合计（{payload.items.length} 行）</span>
                        <strong>
                          {preview?.quotationTotals
                            ? preview.quotationTotals.invalid
                              ? '资料未全，暂无法合计'
                              : `${preview.quotationTotals.total} ${preview.quotationTotals.currency}`
                            : '—'}
                        </strong>
                      </div>
                      <div className="prefill-total-box">
                        <span className="prefill-meta-label">
                          已选成交行 PI 合计（{confirmedIds.size} 行）
                        </span>
                        <strong>
                          {confirmedIds.size === 0
                            ? '未勾选成交行（暂不生成 PI）'
                            : preview?.proformaTotals
                              ? preview.proformaTotals.invalid
                                ? '资料未全，暂无法合计'
                                : `${preview.proformaTotals.total} ${preview.proformaTotals.currency}`
                              : '—'}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {preview && !preview.ok && preview.blockedReason && (
                    <div className="bot-alert" role="alert">
                      <WarningCircle size={16} weight="regular" className="bot-icon-danger" aria-hidden="true"/>
                      <span className="bots-plain-text">{preview.blockedReason}</span>
                    </div>
                  )}

                  {preview && preview.ok && !preview.canFormalExport && (
                    <div className="prefill-warn-block" role="status">
                      <div className="prefill-warn-title">
                        <Warning size={15} weight="regular" className="bot-icon-warn" aria-hidden="true"/>
                        <strong>仍有缺项，保存后请在订单页补充完整，暂不可正式导出</strong>
                      </div>
                      {preview.documentIssues.length > 0 && (
                        <ul className="prefill-bullet-list">
                          {preview.documentIssues.slice(0, 8).map((entry, idx) => (
                            <li key={`doc-issue-${idx}`} className="bots-plain-text">
                              {docTypeNames[entry.view]}：{entry.issue.message}
                            </li>
                          ))}
                          {preview.documentIssues.length > 8 && (
                            <li className="bots-plain-text">
                              另有 {preview.documentIssues.length - 8} 项缺漏，保存后可在订单页逐项核对
                            </li>
                          )}
                        </ul>
                      )}
                    </div>
                  )}

                  {applyError && (
                    <div className="bot-alert" role="alert">
                      <WarningCircle size={16} weight="regular" className="bot-icon-danger" aria-hidden="true"/>
                      <span className="bots-plain-text">{applyError}</span>
                      {versionConflict && (
                        <Btn
                          disabled={refreshingState}
                          onClick={() => void handleRefreshAfterConflict()}
                        >
                          <ArrowsClockwise size={14} weight="regular" aria-hidden="true"/>
                          <span>{refreshingState ? '刷新中…' : '刷新最新状态'}</span>
                        </Btn>
                      )}
                    </div>
                  )}

                  <div className="prefill-footer-actions">
                    <p className="prefill-safety-note">
                      仅创建草稿订单并保留公司默认收款账户、合同条款与固定译文快照；不会自动导出 PDF、生成分享链接或向客户发送消息。
                    </p>
                    <div className="prefill-footer-buttons">
                      <Link className="btn quiet" to="/bots">取消并返回</Link>
                      <Btn
                        primary
                        disabled={applying || !preview?.ok || templates.length === 0}
                        onClick={() => void handleApplyPrefill()}
                      >
                        <FileText size={14} weight="regular" aria-hidden="true"/>
                        <span>{applying ? '正在创建订单…' : '应用并创建新订单'}</span>
                      </Btn>
                    </div>
                  </div>
                </section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
