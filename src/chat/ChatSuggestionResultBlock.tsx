import {useState} from 'react';
import {
  ArrowSquareIn,
  CaretDown,
  CaretUp,
  Check,
  Copy,
  DotsThree,
  ShieldWarning,
  Warning,
  WarningCircle,
} from '@phosphor-icons/react';
import type {ChatSuggestionOption, ChatSuggestionRecord} from '../chat-types';
import {
  LinearChevronDownIcon,
  LinearChevronLeftIcon,
  LinearChevronRightIcon,
} from '../shared/LinearIcons';
import {Btn} from '../shared/ui';
import {
  countUsedLinesInOption,
  lineUsageKey,
  optionGroupKey,
  resolveDisplayLines,
  wholeGroupActionKey,
  type ReplyCardInlineFailure,
  type UsedReplyLinesMap,
} from './chat-reply-cards-state';
import {
  canTakeoverBlockedSuggestion,
  citationTierPresentation,
  formatBlockedLastSentAt,
  normalizeRecommendedAssets,
  normalizeSuggestionTextList,
  resolveOptionForeignText,
  resolveSuggestionBlocked,
  resolveTakeoverGenerateOptions,
  type SuggestionGenerateOptions,
} from './chat-right-panel-state';

export function ChatSuggestionResultBlock({
  visibleSuggestion,
  isRevision = false,
  revisionDisplayNumber = 1,
  canGenerate,
  isGenerating,
  canShowFillAction,
  canFillQuickReplyTarget,
  usePrimaryGenerateBtn,
  activeFill,
  copiedFieldKey,
  usedLinesByKey,
  justUsedKey,
  inlineActionFailure,
  collapsedGroups,
  activeDeckByGroup,
  openMoreGroupKey,
  onToggleGroup,
  onSelectDeckIndex,
  onToggleMoreMenu,
  onQuoteLine,
  onTriggerGenerate,
  onCopyField,
  onCopyOption,
  onFillOption,
  onRetryInlineAction,
}: {
  visibleSuggestion: ChatSuggestionRecord;
  isRevision?: boolean;
  revisionDisplayNumber?: number;
  canGenerate: boolean;
  isGenerating: boolean;
  canShowFillAction: boolean;
  canFillQuickReplyTarget: boolean;
  usePrimaryGenerateBtn: boolean;
  activeFill: {kind: 'suggestion' | 'quickReply'; key: string} | null;
  copiedFieldKey: string;
  usedLinesByKey: UsedReplyLinesMap;
  justUsedKey: string;
  inlineActionFailure: ReplyCardInlineFailure | null;
  collapsedGroups: Readonly<Record<string, boolean>>;
  activeDeckByGroup: Readonly<Record<string, number>>;
  openMoreGroupKey: string;
  onToggleGroup: (groupKey: string) => void;
  onSelectDeckIndex: (groupKey: string, nextIndex: number, focusSelector?: string) => void;
  onToggleMoreMenu: (groupKey: string) => void;
  onQuoteLine: (record: ChatSuggestionRecord, optionIndex: number, lineIndex: number) => void;
  onTriggerGenerate: (extra?: SuggestionGenerateOptions) => void;
  onCopyField: (fieldKey: string, text: string, label: string) => void;
  onCopyOption: (record: ChatSuggestionRecord, index: number, text: string, lineIdx: number | 'all') => void;
  onFillOption: (record: ChatSuggestionRecord, index: number, text: string, lineIdx: number | 'all') => void;
  onRetryInlineAction: (failure: ReplyCardInlineFailure) => void;
}) {
  const [citationsOpen, setCitationsOpen] = useState(false);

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
  const showFooterRow = citations.length > 0 || (!blockedInfo && !isRevision);

  function renderInlineFailure(targetKey: string) {
    if (!inlineActionFailure || inlineActionFailure.key !== targetKey) return null;
    const isBusy =
      inlineActionFailure.action === 'fill' &&
      activeFill?.kind === 'suggestion' &&
      activeFill.key === targetKey;
    return (
      <div className="chat-rc-problem" role="alert">
        <span className="chat-rc-problem-text">
          <WarningCircle size={14} aria-hidden="true"/>
          <span>{inlineActionFailure.message}</span>
        </span>
        <button
          type="button"
          className="chat-rc-btn chat-rc-fill-btn"
          disabled={isBusy}
          onClick={() => onRetryInlineAction(inlineActionFailure)}
        >
          重试
        </button>
      </div>
    );
  }

  function renderOrdinal(displayNumber: number, usedHow: 'fill' | 'copy' | undefined) {
    return (
      <span className="chat-rc-ordinal">
        <span className="chat-rc-num">{displayNumber}</span>
        {usedHow && (
          <span className="chat-rc-mark">
            <Check size={13} weight="bold" aria-hidden="true"/>
            <span>{usedHow === 'fill' ? '已填入' : '已复制'}</span>
          </span>
        )}
      </span>
    );
  }

  function renderLineCard(
    optionIndex: number,
    lineIdx: number,
    foreignText: string,
    chineseMeaning: string,
    displayNumber: number,
  ) {
    const key = lineUsageKey(visibleSuggestion.id, optionIndex, lineIdx);
    const usedHow = usedLinesByKey[key];
    const isJust = justUsedKey === key;
    const cleanForeign = foreignText.trim();
    const isFilling = activeFill?.kind === 'suggestion' && activeFill.key === key;
    const fillDisabled = Boolean(activeFill) || !canFillQuickReplyTarget || !cleanForeign;
    const primaryDisabled = canShowFillAction ? fillDisabled : !cleanForeign;
    const primaryActionLabel = `${canShowFillAction ? '填入' : '复制'}第 ${displayNumber} 句`;

    return (
      <li
        key={key}
        tabIndex={-1}
        className={`chat-rc-line${usedHow ? ' is-used' : ''}${isJust ? ' is-just' : ''}`}
        data-card-key={key}
      >
        <div className="chat-rc-head">
          {renderOrdinal(displayNumber, usedHow)}
          <div className="chat-rc-actions">
            <button
              type="button"
              className="chat-rc-btn chat-rc-change"
              data-quote-trigger={key}
              disabled={isGenerating || !canGenerate || !cleanForeign}
              aria-label={`改写第 ${displayNumber} 句`}
              onClick={() => onQuoteLine(visibleSuggestion, optionIndex, lineIdx)}
            >
              改这句
            </button>
            <button
              type="button"
              className="chat-rc-btn"
              disabled={!cleanForeign}
              aria-label={`复制第 ${displayNumber} 句外文`}
              onClick={() => onCopyOption(visibleSuggestion, optionIndex, foreignText, lineIdx)}
            >
              <Copy size={14} aria-hidden="true"/>
              <span>复制</span>
            </button>
            {canShowFillAction && (
              <button
                type="button"
                className="chat-rc-btn chat-rc-fill-btn"
                disabled={fillDisabled}
                aria-label={`填入第 ${displayNumber} 句外文`}
                onClick={() => onFillOption(visibleSuggestion, optionIndex, foreignText, lineIdx)}
              >
                <ArrowSquareIn size={14} aria-hidden="true"/>
                <span>{isFilling ? '填入中…' : '填入'}</span>
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          className="chat-rc-content"
          data-card-body={key}
          disabled={primaryDisabled}
          title={`${primaryActionLabel}外文`}
          aria-label={`${primaryActionLabel}，${cleanForeign}${chineseMeaning.trim() ? ` ${chineseMeaning.trim()}` : ''}`}
          onClick={event => {
            const sel = typeof window !== 'undefined' ? window.getSelection() : null;
            if (sel && !sel.isCollapsed && sel.anchorNode && event.currentTarget.contains(sel.anchorNode)) {
              return;
            }
            if (canShowFillAction) {
              if (!fillDisabled) onFillOption(visibleSuggestion, optionIndex, foreignText, lineIdx);
            } else if (cleanForeign) {
              onCopyOption(visibleSuggestion, optionIndex, foreignText, lineIdx);
            }
          }}
        >
          {cleanForeign && (
            <span className="chat-rc-en" lang={visibleSuggestion.targetLang || undefined}>
              {foreignText}
            </span>
          )}
          {chineseMeaning.trim() && (
            <span className="chat-rc-zh">{chineseMeaning}</span>
          )}
        </button>

        {renderInlineFailure(key)}
      </li>
    );
  }

  function renderOptionGroup(option: ChatSuggestionOption, optionIndex: number) {
    const gKey = optionGroupKey(visibleSuggestion.id, optionIndex);
    const lines = resolveDisplayLines(option);
    if (lines.length === 0) return null;

    if (isRevision) {
      const firstLine = lines[0];
      return (
        <ol key={gKey} className="chat-rc-lines">
          {renderLineCard(
            optionIndex,
            0,
            firstLine.foreignText,
            firstLine.chineseMeaning,
            revisionDisplayNumber,
          )}
        </ol>
      );
    }

    const isOpen = !collapsedGroups[gKey];
    const isMultiLine = lines.length > 1;
    const rawIdx = activeDeckByGroup[gKey] ?? 0;
    const activeIdx = Math.max(0, Math.min(lines.length - 1, rawIdx));
    const usedCount = countUsedLinesInOption(usedLinesByKey, visibleSuggestion.id, optionIndex, lines.length);
    const moreOpen = openMoreGroupKey === gKey;
    const allKey = wholeGroupActionKey(visibleSuggestion.id, optionIndex);
    const fullForeignText = resolveOptionForeignText(option);
    const isFillingAll = activeFill?.kind === 'suggestion' && activeFill.key === allKey;
    const fillAllDisabled = Boolean(activeFill) || !canFillQuickReplyTarget || !fullForeignText.trim();
    const activeLine = lines[activeIdx];

    return (
      <section key={gKey} className="chat-rc-group" data-group={gKey}>
        <div className="chat-rc-group-title">
          <button
            type="button"
            className="chat-rc-strategy"
            aria-expanded={isOpen}
            onClick={() => onToggleGroup(gKey)}
          >
            {isOpen ? <LinearChevronDownIcon size={14}/> : <LinearChevronRightIcon size={14}/>}
            <strong>{option.strategy}</strong>
          </button>
          <span className="chat-rc-progress">
            已用 {usedCount}/{lines.length}
          </span>
          {isOpen && isMultiLine && (
            <div className="chat-rc-menu" data-more-menu={gKey}>
              <button
                type="button"
                className="chat-rc-btn chat-rc-icon-btn"
                data-more-trigger={gKey}
                aria-expanded={moreOpen}
                aria-label={`${option.strategy}的整段操作`}
                title="整段操作"
                onClick={() => onToggleMoreMenu(gKey)}
              >
                <DotsThree size={16} weight="bold" aria-hidden="true"/>
              </button>
              {moreOpen && (
                <div className="chat-rc-menu-list" role="group" aria-label="整段操作">
                  <button
                    type="button"
                    className="chat-rc-btn"
                    disabled={!fullForeignText.trim()}
                    aria-label="复制整段外文"
                    onClick={() => {
                      onToggleMoreMenu('');
                      onCopyOption(visibleSuggestion, optionIndex, fullForeignText, 'all');
                    }}
                  >
                    <Copy size={14} aria-hidden="true"/>
                    <span>复制整段</span>
                  </button>
                  {canShowFillAction && (
                    <button
                      type="button"
                      className="chat-rc-btn chat-rc-fill-btn"
                      disabled={fillAllDisabled}
                      aria-label="填入整段外文"
                      onClick={() => {
                        onToggleMoreMenu('');
                        onFillOption(visibleSuggestion, optionIndex, fullForeignText, 'all');
                      }}
                    >
                      <ArrowSquareIn size={14} aria-hidden="true"/>
                      <span>{isFillingAll ? '填入中…' : '填入整段'}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {renderInlineFailure(allKey)}

        {isOpen && (
          <>
            {isMultiLine && (
              <div className="chat-rc-deckbar">
                <button
                  type="button"
                  className="chat-rc-btn"
                  data-deck-nav="prev"
                  data-group-key={gKey}
                  disabled={activeIdx === 0}
                  onClick={() => {
                    const nextIdx = Math.max(0, activeIdx - 1);
                    onSelectDeckIndex(
                      gKey,
                      nextIdx,
                      nextIdx === 0 ? `[data-deck-nav="next"][data-group-key="${gKey}"]` : undefined,
                    );
                  }}
                >
                  <LinearChevronLeftIcon size={14}/>
                  <span>上一张</span>
                </button>
                <strong>
                  第 {activeIdx + 1} 张，共 {lines.length} 张
                </strong>
                <button
                  type="button"
                  className="chat-rc-btn"
                  data-deck-nav="next"
                  data-group-key={gKey}
                  disabled={activeIdx === lines.length - 1}
                  onClick={() => {
                    const nextIdx = Math.min(lines.length - 1, activeIdx + 1);
                    onSelectDeckIndex(
                      gKey,
                      nextIdx,
                      nextIdx === lines.length - 1
                        ? `[data-deck-nav="prev"][data-group-key="${gKey}"]`
                        : undefined,
                    );
                  }}
                >
                  <span>下一张</span>
                  <LinearChevronRightIcon size={14}/>
                </button>
              </div>
            )}

            <ol className="chat-rc-lines">
              {renderLineCard(
                optionIndex,
                activeIdx,
                activeLine.foreignText,
                activeLine.chineseMeaning,
                activeIdx + 1,
              )}
              {isMultiLine &&
                lines.map((pair, i) => {
                  if (i === activeIdx) return null;
                  const miniKey = lineUsageKey(visibleSuggestion.id, optionIndex, i);
                  const miniUsed = usedLinesByKey[miniKey];
                  const summary = pair.chineseMeaning.trim() || pair.foreignText.trim();
                  return (
                    <li key={miniKey}>
                      <button
                        type="button"
                        className={`chat-rc-mini${miniUsed ? ' is-used' : ''}`}
                        aria-label={`展开第 ${i + 1} 句，${summary}`}
                        onClick={() =>
                          onSelectDeckIndex(gKey, i, `[data-card-body="${miniKey}"]`)
                        }
                      >
                        {renderOrdinal(i + 1, miniUsed)}
                        <span className="chat-rc-short">{summary}</span>
                        <LinearChevronRightIcon size={14}/>
                      </button>
                    </li>
                  );
                })}
            </ol>
          </>
        )}
      </section>
    );
  }

  return (
    <div className="chat-rp-suggestions-wrap">
      {blockedInfo && (
        <div className="chat-rp-blocked-notice" role="alert">
          <div className="chat-rp-blocked-head">
            <Warning size={14} aria-hidden="true"/>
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
            <WarningCircle size={14} aria-hidden="true"/>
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
            <ShieldWarning size={14} aria-hidden="true"/>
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
        <div className="chat-rc-groups">
          {visibleSuggestion.suggestions.map((option, index) => renderOptionGroup(option, index))}
        </div>
      ) : !blockedInfo ? (
        <p className="chat-rp-empty-line">本次未生成可发送方案，请补充意图后重试。</p>
      ) : null}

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

      {showFooterRow && (
        <div className="chat-rp-sug-foot">
          {citations.length > 0 ? (
            <button
              type="button"
              className="chat-rp-foot-btn"
              aria-expanded={citationsOpen}
              onClick={() => setCitationsOpen(prev => !prev)}
            >
              <span>参考依据 ({citations.length})</span>
              {citationsOpen ? <CaretUp size={11} aria-hidden="true"/> : <CaretDown size={11} aria-hidden="true"/>}
            </button>
          ) : (
            <span/>
          )}
          {!blockedInfo && !isRevision && (
            <button
              type="button"
              className="chat-rp-foot-btn"
              disabled={!canGenerate}
              onClick={() => onTriggerGenerate({deepMode: true, intentOverride: visibleSuggestion.userIntent})}
              title="结合全部策略卡与资料库检索重新起草"
            >
              深度策略重拟
            </button>
          )}
        </div>
      )}

      {citationsOpen && citations.length > 0 && (
        <div className="chat-rp-kb-block" aria-label="本次参考依据">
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
    </div>
  );
}
