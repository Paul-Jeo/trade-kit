import {useEffect, useMemo, useState, type FormEvent} from 'react';
import {ArrowSquareOut, CheckCircle, Warning} from '@phosphor-icons/react';
import type {MarketResearchReport} from '../prospect-types';
import {prospectingClient} from '../shared/prospecting-client';
import {useStore} from '../shared/store-context';
import {Btn, Empty, HelpTip, Input, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  formatShortTimestamp,
  validateResearchDraft,
  type ResearchDraft,
} from './prospecting-state';

const EMPTY_DRAFT: ResearchDraft = {
  productName: '',
  region: '',
  customerProfile: '',
  keywordsText: '',
};

export function ResearchSection({
  reports,
  loading,
  error,
  onReload,
  onReportCreated,
  onReportUpdated,
  onJumpToLeads,
}: {
  reports: MarketResearchReport[];
  loading: boolean;
  error: string;
  onReload: () => void;
  onReportCreated: (report: MarketResearchReport) => void;
  onReportUpdated: (report: MarketResearchReport) => void;
  onJumpToLeads: (prefillQuery: string) => void;
}) {
  const {notify,data} = useStore();
  const productNames = [...new Set(data.productLibrary?.filter(p => !p.disabled).map(p => p.name.trim()).filter(Boolean))];
  const [draft, setDraft] = useState<ResearchDraft>(EMPTY_DRAFT);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(() => reports[0]?.id ?? null);
  const [switchingCode, setSwitchingCode] = useState<string | null>(null);
  const [hsError, setHsError] = useState('');

  useEffect(() => {
    if (!reports.length) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !reports.some(r => r.id === selectedId)) {
      setSelectedId(reports[0].id);
    }
  }, [reports, selectedId]);

  const activeReport = useMemo(
    () => reports.find(r => r.id === selectedId) ?? reports[0] ?? null,
    [reports, selectedId],
  );

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const checked = validateResearchDraft(draft);
    if (!checked.ok) {
      setFormError(checked.error);
      return;
    }
    setFormError('');
    setSubmitting(true);
    try {
      const created = await prospectingClient.createReport(checked.input);
      onReportCreated(created);
      setSelectedId(created.id);
      if (created.status === 'ready') setDraft(prev => prev === draft ? EMPTY_DRAFT : prev);
      notify({text: created.status === 'ready' ? '调研报告已保存' : '已保存初步结果，仍有资料待核对',
        kind: created.status === 'ready' ? 'success' : 'info'});
    } catch (err) {
      setFormError(readableError(err instanceof Error ? err.message : '', '创建研究报告失败，草稿已保留，请重试'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSelectHs(report: MarketResearchReport, code: string) {
    if (switchingCode || code === report.selectedHsCode) return;
    setHsError('');
    setSwitchingCode(code);
    try {
      const updated = await prospectingClient.selectHs(report.id, code, report.hsVersion);
      onReportUpdated(updated);
      notify({text: `已切换 HS 口径至 ${code}，旧结论已标记待重算`, kind: 'info'});
    } catch (err) {
      setHsError(readableError(err instanceof Error ? err.message : '', '切换 HS 编码失败，请刷新后重试'));
    } finally {
      setSwitchingCode(null);
    }
  }

  return (
    <div className="prospecting-research-shell">
      <div className="prospecting-research-create">
        <div className="prospecting-section-bar">
          <div className="prospecting-section-title">
            <h2>市场调研</h2>
            <HelpTip
              label="市场研究说明"
              text="只填产品名称即可发起；地区、客户画像和关键词均为选填。系统会列出多条候选 HS 编码供你对比切换。"
            />
          </div>
        </div>

        <form className="prospecting-research-form" onSubmit={handleSubmit} onKeyDown={preventImeSubmit} noValidate>
          <div className="prospecting-form-grid">
            <Input
              label="产品名称"
              required
              value={draft.productName}
              onChange={v => {
                setDraft(prev => ({...prev, productName: v}));
                if (formError) setFormError('');
              }}
              placeholder="例如：LED 投光灯、光伏组件"
            />
            <Input
              label="目标地区（选填）"
              value={draft.region}
              onChange={v => setDraft(prev => ({...prev, region: v}))}
              placeholder="例如：东南亚、越南"
            />
            <Input
              label="客户画像（选填）"
              value={draft.customerProfile}
              onChange={v => setDraft(prev => ({...prev, customerProfile: v}))}
              placeholder="例如：工程照明进口商、批发分销商"
            />
            <Input
              label="补充关键词（选填）"
              value={draft.keywordsText}
              onChange={v => setDraft(prev => ({...prev, keywordsText: v}))}
              placeholder="逗号或换行分隔，如：IP66, floodlight"
            />
          </div>

          <div className="prospecting-form-foot">
            {formError && <p className="prospecting-inline-error" role="alert">{formError}</p>}
            {productNames.length > 0 && (
                <select aria-label="从产品库选择" value={productNames.includes(draft.productName) ? draft.productName : ''}
                  onChange={e => {
                    const productName = e.target.value;
                    setDraft(prev => ({...prev,productName}));
                    setFormError('');
                  }}>
                  <option value="">从产品库选择</option>
                  {productNames.map(name => <option key={name}>{name}</option>)}
                </select>
            )}
            <Btn type="submit" primary disabled={submitting}>
              {submitting ? '正在核对编码和行情…' : '一键调研'}
            </Btn>
          </div>
        </form>
      </div>

      {error && (
        <div className="prospecting-banner is-danger" role="alert">
          <span>{error}</span>
          <Btn quiet onClick={onReload}>重试</Btn>
        </div>
      )}

      {loading && reports.length === 0 ? (
        <div className="prospecting-state-box" role="status">正在读取市场研究记录…</div>
      ) : reports.length === 0 ? (
        <div className="prospecting-state-box">
          <Empty title="还没有市场研究报告">
            <p>在上方填写产品名称即可启动首次研究，自动列出候选 HS 编码与核验来源。</p>
          </Empty>
        </div>
      ) : (
        <div className="prospecting-research-split">
          <aside className="prospecting-report-list" aria-label="研究报告列表">
            <div className="prospecting-list-head">
              <span>研究记录</span>
              <span className="prospecting-num">{reports.length} 份</span>
            </div>
            <div className="prospecting-list-scroll">
              {reports.map(report => {
                const selected = activeReport?.id === report.id;
                return (
                  <button
                    key={report.id}
                    type="button"
                    className={`prospecting-report-item${selected ? ' is-active' : ''}`}
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => {
                      setSelectedId(report.id);
                      setHsError('');
                    }}
                  >
                    <div className="prospecting-report-item-top">
                      <strong>{report.productName}</strong>
                      {report.stale ? (
                        <span className="prospecting-chip is-warn">旧口径待重算</span>
                      ) : (
                        <span className={`prospecting-chip ${report.status === 'ready' ? 'is-ok' : 'is-muted'}`}>
                          {report.status === 'ready' ? '已就绪' : '待核对'}
                        </span>
                      )}
                    </div>
                    <div className="prospecting-report-item-meta">
                      <span>{report.region || '不限地区'}</span>
                      {report.selectedHsCode && (
                        <span className="prospecting-mono">HS {report.selectedHsCode}</span>
                      )}
                      <span className="prospecting-num">{formatShortTimestamp(report.updatedAt)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {activeReport && (
            <article className="prospecting-report-detail" aria-label={`研究详情：${activeReport.productName}`}>
              <header className="prospecting-detail-head">
                <div className="prospecting-detail-title">
                  <div className="prospecting-detail-title-row">
                    <h3>{activeReport.productName}</h3>
                    <span className={`prospecting-chip ${activeReport.status === 'ready' ? 'is-ok' : 'is-muted'}`}>
                      {activeReport.status === 'ready' ? '已就绪' : '待人工核对'}
                    </span>
                    <span className="prospecting-chip is-info prospecting-num">
                      口径 v{activeReport.hsVersion}
                    </span>
                    {activeReport.stale && (
                      <span className="prospecting-chip is-warn">旧口径待重算</span>
                    )}
                  </div>
                  <div className="prospecting-detail-meta">
                    <span>地区：{activeReport.region || '未指定'}</span>
                    <span>画像：{activeReport.customerProfile || '未指定'}</span>
                    <span className="prospecting-num">更新：{formatShortTimestamp(activeReport.updatedAt)}</span>
                  </div>
                  {activeReport.keywords && activeReport.keywords.length > 0 && (
                    <div className="prospecting-keyword-list">
                      {activeReport.keywords.map(kw => (
                        <span key={kw} className="prospecting-chip is-muted">{kw}</span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="prospecting-detail-actions">
                  <Btn
                    quiet
                    onClick={() =>
                      onJumpToLeads(
                        [activeReport.productName, activeReport.region, activeReport.selectedHsCode,
                          activeReport.customerProfile, ...activeReport.keywords ?? []].filter(Boolean).join(' ').slice(0,200),
                      )
                    }
                  >
                    按此方向找客
                  </Btn>
                </div>
              </header>

              {activeReport.stale && (
                <div className="prospecting-banner is-warn" role="status">
                  <div className="prospecting-banner-lead">
                    <Warning size={16} weight="fill" aria-hidden="true"/>
                    <span>
                      <strong>旧口径待重算：</strong>
                      {activeReport.staleReason || 'HS 编码已调整，原报告结论仍保留供对照，请按新口径复核或新建研究。'}
                    </span>
                  </div>
                </div>
              )}

              <section className="prospecting-detail-block">
                <h4>研究结论摘要</h4>
                <p className="prospecting-summary-text">{activeReport.summary}</p>
              </section>

              <section className="prospecting-detail-block">
                <div className="prospecting-block-head">
                  <h4>候选 HS 编码</h4>
                  <span className="prospecting-muted-note">
                    {activeReport.selectedHsCode
                      ? `当前选中：${activeReport.selectedHsCode}`
                      : '尚未选中编码'}
                  </span>
                </div>

                {hsError && (
                  <div className="prospecting-inline-error" role="alert">
                    {hsError}
                    <button type="button" className="prospecting-link-btn" onClick={onReload}>
                      刷新最新状态
                    </button>
                  </div>
                )}

                {activeReport.hsCandidates.length === 0 ? (
                  <p className="prospecting-muted-note">
                    当前暂无自动匹配的候选 HS 编码，可结合材质、功率与用途补充检索。
                  </p>
                ) : (
                  <ul className="prospecting-hs-list">
                    {activeReport.hsCandidates.map(candidate => {
                      const isCurrent = candidate.code === activeReport.selectedHsCode;
                      const isBusy = switchingCode === candidate.code;
                      return (
                        <li
                          key={candidate.code}
                          className={`prospecting-hs-row${isCurrent ? ' is-selected' : ''}`}
                        >
                          <div className="prospecting-hs-info">
                            <span className="prospecting-mono prospecting-hs-code">{candidate.code}</span>
                            <span className="prospecting-hs-label">{candidate.label}</span>
                          </div>
                          {isCurrent ? (
                            <span className="prospecting-chip is-ok">
                              <CheckCircle size={12} weight="fill" aria-hidden="true"/>
                              当前口径
                            </span>
                          ) : (
                            <Btn
                              quiet
                              className="prospecting-sm-btn"
                              disabled={Boolean(switchingCode)}
                              onClick={() => void handleSelectHs(activeReport, candidate.code)}
                            >
                              {isBusy ? '切换中…' : '切换为此编码'}
                            </Btn>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="prospecting-detail-block">
                <h4>区域销售与进口行情</h4>
                {activeReport.regionMetrics?.length ? (
                  <div className="prospecting-table-wrap">
                    <table className="prospecting-table prospecting-market-table" aria-label="地区行情">
                      <thead><tr>
                        <th>地区</th><th>需求</th><th>销售或进口量</th><th>价格区间</th><th>统计口径与备注</th>
                      </tr></thead>
                      <tbody>{activeReport.regionMetrics.map((metric,index) => (
                        <tr key={index}>
                          <td>{metric.region}</td><td>{metric.demandLevel || '—'}</td>
                          <td>{metric.estimatedVolume || '—'}</td><td>{metric.priceRange || '—'}</td>
                          <td>{metric.note || '—'}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : <p className="prospecting-muted-note">暂无可核对的地区行情，可补充目标地区或关键词后重新调研。</p>}
              </section>

              <section className="prospecting-detail-block">
                <h4>可追溯来源</h4>
                {activeReport.sources.length === 0 ? (
                  <p className="prospecting-muted-note">暂无可引用的公开资料。</p>
                ) : (
                  <ul className="prospecting-source-list">
                    {activeReport.sources.map((src, idx) => (
                      <li key={`${src.url}-${idx}`} className="prospecting-source-row">
                        <div className="prospecting-source-main">
                          <span className="prospecting-chip is-muted">来源 {idx+1} · {src.lineRef || '公开资料'}</span>
                          <p>{src.excerpt}</p>
                        </div>
                        <a
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="prospecting-ext-link"
                        >
                          查看来源
                          <ArrowSquareOut size={13} aria-hidden="true"/>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {activeReport.hsHistory.length > 0 && (
                <section className="prospecting-detail-block">
                  <h4>HS 口径版本记录</h4>
                  <ul className="prospecting-history-list">
                    {activeReport.hsHistory.map(entry => (
                      <li key={`${entry.version}-${entry.code}`} className="prospecting-history-row">
                        <span className="prospecting-chip is-muted prospecting-num">v{entry.version}</span>
                        <span className="prospecting-mono">{entry.code}</span>
                        <span className="prospecting-muted-note prospecting-num">
                          {formatShortTimestamp(entry.changedAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </article>
          )}
        </div>
      )}
    </div>
  );
}
