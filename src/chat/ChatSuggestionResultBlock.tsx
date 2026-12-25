import {
  ArrowSquareIn,
  Check,
  Copy,
  ShieldWarning,
  Warning,
  WarningCircle,
} from '@phosphor-icons/react';
import type {ChatSuggestionRecord} from '../chat-types';
import {Btn} from '../shared/ui';
import {
  canTakeoverBlockedSuggestion,
  citationTierPresentation,
  formatBlockedLastSentAt,
  formatSuggestionMetricsSummary,
  normalizeRecommendedAssets,
  normalizeSuggestionTextList,
  resolveOptionForeignText,
  resolveSuggestionBlocked,
  resolveSuggestionLines,
  resolveTakeoverGenerateOptions,
  type SuggestionGenerateOptions,
} from './chat-right-panel-state';
import {chatLanguageLabel, formatMessageTime} from './chat-utils';

function formatSuggestionHistoryLabel(record: ChatSuggestionRecord, index: number): string {
  const time = formatMessageTime(record.createdAt);
  const lang = chatLanguageLabel(record.targetLang) || record.targetLang;
  const prefix = index === 0 ? '最新' : `历史 ${index}`;
  return [prefix, time, lang].filter(Boolean).join(' · ');
}

export function ChatSuggestionResultBlock({
  threadId,
  recentSuggestions,
  visibleSuggestion,
  canGenerate,
  canShowFillAction,
  canFillQuickReplyTarget,
  usePrimaryGenerateBtn,
  activeFill,
  copiedKey,
  copiedFieldKey,
  usedLineKeys,
  onSelectSuggestion,
  onTriggerGenerate,
  onCopyField,
  onCopyOption,
  onFillOption,
}: {
  threadId: string | null;
  recentSuggestions: readonly ChatSuggestionRecord[];
  visibleSuggestion: ChatSuggestionRecord;
  canGenerate: boolean;
  canShowFillAction: boolean;
  canFillQuickReplyTarget: boolean;
  usePrimaryGenerateBtn: boolean;
  activeFill: {kind: 'suggestion' | 'quickReply'; key: string} | null;
  copiedKey: string;
  copiedFieldKey: string;
  usedLineKeys: ReadonlySet<string>;
  onSelectSuggestion: (threadId: string, suggestionId: string) => void;
  onTriggerGenerate: (extra?: SuggestionGenerateOptions) => void;
  onCopyField: (fieldKey: string, text: string, label: string) => void;
  onCopyOption: (record: ChatSuggestionRecord, index: number, text: string, lineIdx?: number) => void;
  onFillOption: (record: ChatSuggestionRecord, index: number, text: string, lineIdx?: number) => void;
}) {
  const metadata = visibleSuggestion.metadata;
  const blockedInfo = resolveSuggestionBlocked(visibleSuggestion);
  const blockedLastSentText = blockedInfo ? formatBlockedLastSentAt(blockedInfo.lastSentAt) : '';
  const canTakeover = canTakeoverBlockedSuggestion(visibleSuggestion, canGenerate);
  const cardId = metadata?.cardId?.trim() ?? '';
  const cardTitle = metadata?.cardTitle?.trim() ?? '';
  const diagnosis = metadata?.diagnosis?.trim() ?? '';
  const hasDiagnosis = Boolean(cardId || cardTitle || diagnosis);
  const citations = (metadata?.citations ?? []).filter(
    item => Boolean(item && (item.label?.trim() || item.detail?.trim())),
  );
  const unverifiedItems = normalizeSuggestionTextList(metadata?.unverifiedItems);
  const postCheckWarnings = normalizeSuggestionTextList(metadata?.postCheckWarnings);
  const recommendedAssets = normalizeRecommendedAssets(metadata?.recommendedAssets);
  const metricsSummary = formatSuggestionMetricsSummary(metadata?.metrics, visibleSuggestion.provider);

  return (
    <div className="chat-rp-suggestions-wrap" aria-live="polite">
      <div className="chat-rp-suggestion-record-meta">
        <span>
          {chatLanguageLabel(visibleSuggestion.targetLang) || visibleSuggestion.targetLang}
          {visibleSuggestion.createdAt ? ` · ${formatMessageTime(visibleSuggestion.createdAt)}` : ''}
        </span>
        {recentSuggestions.length > 1 && threadId && (
          <select
            className="chat-rp-history-select"
            aria-label="切换历史建议"
            value={visibleSuggestion.id}
            onChange={e => onSelectSuggestion(threadId, e.target.value)}
          >
            {recentSuggestions.map((record, index) => (
              <option key={record.id} value={record.id}>
                {formatSuggestionHistoryLabel(record, index)}
              </option>
            ))}
          </select>
        )}
      </div>

      {visibleSuggestion.userIntent.trim() && (
        <div className="chat-rp-record-intent" title={visibleSuggestion.userIntent.trim()}>
          意图：{visibleSuggestion.userIntent.trim()}
        </div>
      )}

      {blockedInfo && (
        <div className="chat-rp-blocked-notice" role="alert">
          <div className="chat-rp-blocked-head">
            <Warning size={14} aria-hidden/>
            <strong>同事近期已跟进，已暂缓起草</strong>
          </div>
          <p className="chat-rp-blocked-body">
            {blockedInfo.reason || '检测到同事近期与该客户有沟通记录，请确认后再接手回复。'}
          </p>
          {(blockedInfo.colleagueName || blockedLastSentText) && (
            <div className="chat-rp-blocked-meta">
              {blockedInfo.colleagueName && <span>跟进同事：{blockedInfo.colleagueName}</span>}
              {blockedLastSentText && <span>最近回复：{blockedLastSentText}</span>}
            </div>
          )}
          <div className="chat-rp-blocked-actions">
            <Btn
              primary={usePrimaryGenerateBtn}
              className={usePrimaryGenerateBtn ? undefined : 'chat-rp-ink-btn'}
              disabled={!canTakeover}
              onClick={() => onTriggerGenerate(resolveTakeoverGenerateOptions(visibleSuggestion))}
            >
              确认接手并起草
            </Btn>
          </div>
        </div>
      )}

      {hasDiagnosis && (
        <div className="chat-rp-diagnosis">
          <div className="chat-rp-diagnosis-head">
            <span className="chat-rp-sub-label">策略诊断</span>
            {cardId && <span className="chat-rp-card-code mono">{cardId}</span>}
            {cardTitle && (
              <span className="chat-rp-card-title" title={cardTitle}>
                {cardTitle}
              </span>
            )}
          </div>
          {diagnosis && <p className="chat-rp-diagnosis-text pre-wrap">{diagnosis}</p>}
        </div>
      )}

      {unverifiedItems.length > 0 && (
        <div className="chat-rp-warn-strip" role="note" aria-label="待核实事项">
          <div className="chat-rp-warn-strip-head">
            <WarningCircle size={14} aria-hidden/>
            <span className="chat-rp-warn-tag">[待核实]</span>
            <span>发送前请核实</span>
          </div>
          <ul className="chat-rp-warn-list">
            {unverifiedItems.map((item, idx) => (
              <li key={`${visibleSuggestion.id}:unverified:${idx}`}>{item}</li>
            ))}
          </ul>
        </div>
      )}

      {postCheckWarnings.length > 0 && (
        <div className="chat-rp-postcheck-strip" role="alert" aria-label="发前检查提醒">
          <div className="chat-rp-warn-strip-head">
            <ShieldWarning size={14} aria-hidden/>
            <span>发前检查提醒</span>
          </div>
          <ul className="chat-rp-warn-list">
            {postCheckWarnings.map((warning, idx) => (
              <li key={`${visibleSuggestion.id}:postcheck:${idx}`}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {visibleSuggestion.suggestions.length > 0 ? (
        <ol className="chat-rp-suggestion-list">
          {visibleSuggestion.suggestions.map((option, index) => {
            const key = `${visibleSuggestion.id}:${index}`;
            const isAdopted = visibleSuggestion.adoptedIndex === index;
            const isCopied = copiedKey === key;
            const isFilling = activeFill?.kind === 'suggestion' && activeFill.key === key;
            const lines = resolveSuggestionLines(option);
            const isMultiLine = lines.length > 1;
            const fullForeignText = resolveOptionForeignText(option);
            return (
              <li
                key={key}
                className={`chat-rp-suggestion-item${isAdopted ? ' is-adopted' : ''}`}
              >
                <div className="chat-rp-suggestion-top">
                  <div className="chat-rp-suggestion-tags">
                    <span className="chat-tag is-neutral">{option.strategy}</span>
                    {isAdopted && <span className="chat-tag is-ok">已采用</span>}
                  </div>

                  <div className="chat-rp-suggestion-actions">
                    {canShowFillAction ? (
                      <>
                        <Btn
                          className="chat-rp-option-main-btn"
                          disabled={Boolean(activeFill) || !canFillQuickReplyTarget || !fullForeignText}
                          onClick={() => onFillOption(visibleSuggestion, index, fullForeignText)}
                        >
                          <ArrowSquareIn size={13} aria-hidden/>
                          {isFilling ? '填入中…' : isMultiLine ? '填入整段' : '填入输入框'}
                        </Btn>
                        <Btn
                          quiet
                          disabled={!fullForeignText}
                          onClick={() => onCopyOption(visibleSuggestion, index, fullForeignText)}
                        >
                          {isCopied ? <Check size={13} aria-hidden/> : <Copy size={13} aria-hidden/>}
                          {isCopied ? '已复制' : isMultiLine ? '复制整段' : '复制外文'}
                        </Btn>
                      </>
                    ) : (
                      <Btn
                        className="chat-rp-option-main-btn"
                        disabled={!fullForeignText}
                        onClick={() => onCopyOption(visibleSuggestion, index, fullForeignText)}
                      >
                        {isCopied ? <Check size={13} aria-hidden/> : <Copy size={13} aria-hidden/>}
                        {isCopied ? '已复制' : isMultiLine ? '复制整段' : '复制外文'}
                      </Btn>
                    )}
                  </div>
                </div>

                {lines.length > 0 ? (
                  <ol className="chat-rp-suggestion-lines">
                    {lines.map((line, lineIdx) => {
                      const lineKey = `${key}:line:${lineIdx}`;
                      const lineText = line.foreignText.trim();
                      const isLineCopied = copiedKey === lineKey;
                      const isLineFilling = activeFill?.kind === 'suggestion' && activeFill.key === lineKey;
                      const isLineUsed = usedLineKeys.has(lineKey);
                      return (
                        <li key={lineKey} className="chat-rp-suggestion-line">
                          {isMultiLine && lineText && (
                            <div className="chat-rp-line-head">
                              <span
                                className={`chat-rp-line-idx${isLineUsed ? ' is-used' : ''}`}
                                aria-label={isLineUsed ? `第 ${lineIdx + 1} 句已使用` : `第 ${lineIdx + 1} 句`}
                              >
                                {isLineUsed ? <Check size={10} weight="bold" aria-hidden/> : lineIdx + 1}
                              </span>
                              <div className="chat-rp-line-actions">
                                {canShowFillAction && (
                                  <button
                                    type="button"
                                    className="chat-rp-line-btn"
                                    disabled={Boolean(activeFill) || !canFillQuickReplyTarget}
                                    title={`仅将第 ${lineIdx + 1} 句填入发送框`}
                                    onClick={() => onFillOption(visibleSuggestion, index, lineText, lineIdx)}
                                  >
                                    <ArrowSquareIn size={12} aria-hidden/>
                                    <span>{isLineFilling ? '填入中…' : '填入'}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="chat-rp-line-btn"
                                  title={`仅复制第 ${lineIdx + 1} 句外文`}
                                  onClick={() => onCopyOption(visibleSuggestion, index, lineText, lineIdx)}
                                >
                                  {isLineCopied ? <Check size={12} aria-hidden/> : <Copy size={12} aria-hidden/>}
                                  <span>{isLineCopied ? '已复制' : '复制'}</span>
                                </button>
                              </div>
                            </div>
                          )}
                          {lineText && (
                            <div className="chat-rp-suggestion-line-foreign pre-wrap">
                              {line.foreignText}
                            </div>
                          )}
                          {line.chineseMeaning.trim() && (
                            <div className="chat-rp-suggestion-line-zh pre-wrap">
                              {line.chineseMeaning}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <>
                    <div className="chat-rp-suggestion-foreign pre-wrap">{option.foreignText}</div>
                    {option.chineseMeaning && (
                      <div className="chat-rp-suggestion-zh pre-wrap">{option.chineseMeaning}</div>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      ) : !blockedInfo ? (
        <p className="chat-rp-empty-line">本次未生成可发送方案，请补充意图后重试。</p>
      ) : null}

      {citations.length > 0 && (
        <div className="chat-rp-kb-block" aria-label="本次参考依据">
          <div className="chat-rp-kb-block-head">
            <span className="chat-rp-sub-label">参考依据</span>
            <span className="chat-rp-subcount">{citations.length} 条</span>
          </div>
          <ul className="chat-rp-citation-list">
            {citations.map((citation, idx) => {
              const tier = citationTierPresentation(citation.tier);
              return (
                <li key={`${visibleSuggestion.id}:cit:${idx}`} className="chat-rp-citation-item">
                  <div className="chat-rp-citation-top">
                    <span className={`chat-tag is-${tier.tone}`}>{tier.label}</span>
                    {citation.label.trim() && (
                      <strong className="chat-rp-citation-label">{citation.label}</strong>
                    )}
                  </div>
                  {citation.detail.trim() && (
                    <p className={`chat-rp-citation-detail pre-wrap${citation.tier === 'quote' ? ' is-quote' : ''}`}>
                      {citation.detail}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {recommendedAssets.length > 0 && (
        <div className="chat-rp-kb-block" aria-label="建议附带素材">
          <div className="chat-rp-kb-block-head">
            <span className="chat-rp-sub-label">建议附带素材</span>
            <span className="chat-rp-subcount">{recommendedAssets.length} 份</span>
          </div>
          <ul className="chat-rp-asset-list">
            {recommendedAssets.map((asset, idx) => {
              const assetKey = asset.id || `${idx}:${asset.filename}`;
              const copyFieldKey = `asset:${visibleSuggestion.id}:${assetKey}`;
              const isAssetCopied = copiedFieldKey === copyFieldKey;
              const filename = asset.filename.trim();
              const title = asset.title.trim() || filename;
              return (
                <li key={assetKey} className="chat-rp-asset-item">
                  <div className="chat-rp-asset-top">
                    <div className="chat-rp-asset-title-row">
                      <span className="chat-tag is-ok">可外发</span>
                      <strong className="chat-rp-asset-title" title={title}>{title}</strong>
                    </div>
                    {filename && (
                      <button
                        type="button"
                        className="chat-rp-mini-btn"
                        onClick={() => onCopyField(copyFieldKey, filename, '文件名')}
                      >
                        {isAssetCopied ? '已复制' : '复制文件名'}
                      </button>
                    )}
                  </div>
                  {filename && filename !== title && (
                    <div className="chat-rp-asset-filename mono" title={filename}>{filename}</div>
                  )}
                  {asset.cautionNote?.trim() && (
                    <p className="chat-rp-asset-caution">备注：{asset.cautionNote.trim()}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {metricsSummary && <div className="chat-rp-metrics-footer">{metricsSummary}</div>}
    </div>
  );
}
