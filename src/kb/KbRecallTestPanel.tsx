import {useEffect, useRef, useState} from 'react';
import {ImageSquare, ShieldCheck, WarningCircle} from '@phosphor-icons/react';
import type {KbRecallTestResponse, KbStockStatus} from '../kb-types';
import {LinearSearchIcon} from '../shared/LinearIcons';
import {Btn, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {splitTagsInput} from './kb-classify';
import {runKbRecallTest} from './kb-client';

const STOCK_LABEL: Record<KbStockStatus, {label: string; tone: 'is-ok' | 'is-warn' | 'is-danger' | 'is-muted'}> = {
  in_stock: {label: '有货', tone: 'is-ok'},
  check_required: {label: '需核实', tone: 'is-warn'},
  restricted: {label: '限售', tone: 'is-danger'},
  out: {label: '缺货', tone: 'is-muted'},
};

export function KbRecallTestPanel({
  companyId,
  canEdit,
}: {
  companyId: string;
  canEdit: boolean;
}) {
  const [queryText, setQueryText] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<KbRecallTestResponse | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    setResult(null);
    setError('');
    setQueryText('');
    setTagsText('');
  }, [companyId]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const handleRun = async () => {
    const clean = queryText.trim();
    if (!clean) {
      setError('请输入模拟客户问题或产品型号。');
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setError('');
    try {
      const tags = splitTagsInput(tagsText);
      const data = await runKbRecallTest(
        {
          companyId,
          queryText: clean,
          ...(tags.length ? {tags} : {}),
          limit: 5,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setResult(data);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(readableError(err instanceof Error ? err.message : '', '召回测试未完成，请稍后重试。'));
    } finally {
      if (!controller.signal.aborted) setRunning(false);
    }
  };

  const diag = result?.diagnostics;
  const blockedTotal =
    (diag?.blockedForbiddenAssets ?? 0) +
    (diag?.blockedDeprecatedEntries ?? 0) +
    (diag?.blockedInternalRules ?? 0);
  const hasAnyHit = Boolean(
    result && (result.facts.length > 0 || result.quotes.length > 0 || result.assets.length > 0),
  );

  return (
    <aside className="kb-recall-panel" aria-label="3 秒召回自测">
      <header className="kb-recall-head">
        <div className="kb-recall-title">
          <LinearSearchIcon size={14} />
          <h2>3 秒召回自测</h2>
        </div>
        {result && (
          <span className="kb-recall-elapsed kb-num" data-testid="kb-recall-elapsed">
            {result.elapsedMs} ms
          </span>
        )}
      </header>

      <form
        className="kb-recall-form"
        onKeyDown={preventImeSubmit}
        onSubmit={e => {
          e.preventDefault();
          void handleRun();
        }}
      >
        <label className="form-field">
          <span className="visually-hidden">客户询盘或关键词</span>
          <input
            type="search"
            aria-label="召回自测问题"
            value={queryText}
            onChange={e => setQueryText(e.target.value)}
            placeholder="输入客户询盘，如 590W 报价 / 证书"
          />
        </label>

        <div className="kb-recall-controls">
          <input
            type="text"
            className="kb-recall-tags-input"
            aria-label="召回自测标签过滤"
            value={tagsText}
            onChange={e => setTagsText(e.target.value)}
            placeholder="标签筛选（选填）"
          />
          <Btn primary type="submit" disabled={running}>
            {running ? '自测中…' : '测试召回'}
          </Btn>
        </div>

        {error && (
          <div className="kb-inline-error" role="alert">
            <WarningCircle size={15} weight="fill" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
      </form>

      {result ? (
        <div className="kb-recall-results" data-testid="kb-recall-results">
          {diag && (blockedTotal > 0 || diag.redactedFactCount > 0) && (
            <div className="kb-recall-guard" role="status" data-testid="kb-recall-guard">
              <ShieldCheck size={15} aria-hidden="true" />
              <div className="kb-recall-guard-text">
                {blockedTotal > 0 && (
                  <span>
                    已安全拦截：
                    {[
                      diag.blockedForbiddenAssets ? `${diag.blockedForbiddenAssets} 份禁发素材` : '',
                      diag.blockedDeprecatedEntries ? `${diag.blockedDeprecatedEntries} 条已废弃` : '',
                      diag.blockedInternalRules ? `${diag.blockedInternalRules} 条内部红线` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
                {diag.redactedFactCount > 0 && (
                  <span>
                    已自动脱敏 {diag.redactedFactCount} 条敏感字段
                    {diag.redactedTerms.length ? `（${diag.redactedTerms.join('、')}）` : ''}
                  </span>
                )}
              </div>
            </div>
          )}

          {!hasAnyHit && (
            <div className="kb-recall-empty">
              未命中对外可发条目。可换产品型号、英文别名或先同步产品库 SKU。
            </div>
          )}

          {result.quotes.length > 0 && (
            <section className="kb-recall-section">
              <header className="kb-recall-section-head">
                <h3>对外报价命中</h3>
                <span className="kb-num">{result.quotes.length}</span>
              </header>
              <ul className="kb-recall-list">
                {result.quotes.map(quote => {
                  const stock = STOCK_LABEL[quote.stockStatus] ?? STOCK_LABEL.check_required;
                  return (
                    <li key={quote.rowId} className="kb-recall-item">
                      <div className="kb-recall-item-top">
                        <strong>
                          {[quote.brand, quote.model].filter(Boolean).join(' · ')}
                        </strong>
                        <span className={`kb-pill ${stock.tone}`}>{stock.label}</span>
                      </div>
                      {quote.spec && <p className="kb-recall-sub">{quote.spec}</p>}
                      <p className="kb-recall-price kb-num">{quote.formulaText}</p>
                      {canEdit && quote.internalFormula && (
                        <p className="kb-recall-internal kb-num">内部核算：{quote.internalFormula}</p>
                      )}
                      {quote.restrictedWarning && (
                        <p className="kb-restriction-note">{quote.restrictedWarning}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {result.facts.length > 0 && (
            <section className="kb-recall-section">
              <header className="kb-recall-section-head">
                <h3>对外知识命中</h3>
                <span className="kb-num">{result.facts.length}</span>
              </header>
              <ul className="kb-recall-list">
                {result.facts.map(fact => (
                  <li key={fact.id} className="kb-recall-item">
                    <div className="kb-recall-item-top">
                      <strong>{fact.title}</strong>
                      {fact.topic && <span className="kb-pill is-neutral">{fact.topic}</span>}
                    </div>
                    <p className="kb-recall-snippet">{fact.content}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {result.assets.length > 0 && (
            <section className="kb-recall-section">
              <header className="kb-recall-section-head">
                <h3>可挂载外发素材</h3>
                <span className="kb-num">{result.assets.length}</span>
              </header>
              <ul className="kb-recall-list">
                {result.assets.map(asset => (
                  <li key={asset.id} className="kb-recall-asset-item">
                    <span className="kb-asset-thumb-box">
                      {asset.previewUrl ? (
                        <img src={asset.previewUrl} alt={asset.title || asset.filename} loading="lazy" />
                      ) : (
                        <ImageSquare size={18} aria-hidden="true" />
                      )}
                    </span>
                    <div className="kb-recall-asset-meta">
                      <strong>{asset.title || asset.filename}</strong>
                      <span className="kb-path-mono">{asset.relativePath || asset.filename}</span>
                    </div>
                    <span className="kb-pill is-ok">可外发</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : (
        <div className="kb-recall-placeholder">
          输入客户常问型号、价格或资质，即时核验对外召回结果与内部红线拦截。
        </div>
      )}
    </aside>
  );
}
