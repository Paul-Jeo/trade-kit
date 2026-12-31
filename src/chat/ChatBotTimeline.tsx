import type {ChatSuggestionRecord, ChatSuggestionRevision} from '../chat-types';
import {BotMarkdown} from '../shared/BotMarkdown';
import {LinearChevronDownIcon, LinearChevronRightIcon} from '../shared/LinearIcons';
import {ChatSuggestionResultBlock} from './ChatSuggestionResultBlock';
import {
  countSuggestionDisplayLines,
  formatTimelineClock,
  isSuggestionRoundExpanded,
  resolveRevisionDisplayNumber,
  type BotTimelineItem,
  type ReplyCardInlineFailure,
  type UsedReplyLinesMap,
} from './chat-reply-cards-state';
import type {SuggestionGenerateOptions} from './chat-right-panel-state';

export function ChatBotTimeline({
  timelineItems,
  latestSuggestionId,
  suggestionsById,
  botDisplayName,
  expandedRoundsById,
  collapsedGroups,
  activeDeckByGroup,
  openMoreGroupKey,
  canTriggerCardAction,
  isGenerating,
  canShowFillAction,
  canFillQuickReplyTarget,
  usePrimaryGenerateBtn,
  activeFill,
  copiedFieldKey,
  usedLinesByKey,
  justUsedKey,
  inlineActionFailure,
  onToggleRound,
  onToggleGroup,
  onSelectDeckIndex,
  onToggleMoreMenu,
  onQuoteLine,
  onJumpToRevisionSource,
  onTriggerGenerate,
  onCopyField,
  onCopyOption,
  onFillOption,
  onRetryInlineAction,
}: {
  timelineItems: readonly BotTimelineItem[];
  latestSuggestionId: string | null;
  suggestionsById: ReadonlyMap<string, ChatSuggestionRecord>;
  botDisplayName: string;
  expandedRoundsById: Readonly<Record<string, boolean>>;
  collapsedGroups: Readonly<Record<string, boolean>>;
  activeDeckByGroup: Readonly<Record<string, number>>;
  openMoreGroupKey: string;
  canTriggerCardAction: boolean;
  isGenerating: boolean;
  canShowFillAction: boolean;
  canFillQuickReplyTarget: boolean;
  usePrimaryGenerateBtn: boolean;
  activeFill: {kind: 'suggestion' | 'quickReply'; key: string} | null;
  copiedFieldKey: string;
  usedLinesByKey: UsedReplyLinesMap;
  justUsedKey: string;
  inlineActionFailure: ReplyCardInlineFailure | null;
  onToggleRound: (suggestionId: string, nextExpanded: boolean) => void;
  onToggleGroup: (groupKey: string) => void;
  onSelectDeckIndex: (groupKey: string, nextIndex: number, focusSelector?: string) => void;
  onToggleMoreMenu: (groupKey: string) => void;
  onQuoteLine: (record: ChatSuggestionRecord, optionIndex: number, lineIndex: number) => void;
  onJumpToRevisionSource: (revisionOf: ChatSuggestionRevision) => void;
  onTriggerGenerate: (extra?: SuggestionGenerateOptions) => void;
  onCopyField: (fieldKey: string, text: string, label: string) => void;
  onCopyOption: (record: ChatSuggestionRecord, index: number, text: string, lineIdx: number | 'all') => void;
  onFillOption: (record: ChatSuggestionRecord, index: number, text: string, lineIdx: number | 'all') => void;
  onRetryInlineAction: (failure: ReplyCardInlineFailure) => void;
}) {
  function formatRevisionRefSummary(revisionOf: ChatSuggestionRevision): string {
    const sourceRecord = suggestionsById.get(revisionOf.suggestionId);
    const sourceTime = sourceRecord ? formatTimelineClock(sourceRecord.createdAt) : '';
    const displayNum = sourceRecord?.metadata?.revisionOf
      ? resolveRevisionDisplayNumber(sourceRecord, suggestionsById)
      : (revisionOf.lineIndex ?? 0) + 1;
    const prefix = sourceTime ? `引用 ${sourceTime} 的第 ${displayNum} 句` : `引用原第 ${displayNum} 句`;
    return `${prefix} · ${revisionOf.foreignText}`;
  }

  return (
    <div className="chat-rc-flow" aria-live="polite">
      {timelineItems.map(item => {
        if (item.kind === 'botExchange') {
          return (
            <section key={item.id} className="chat-rc-exchange" data-timeline-kind="bot">
              {item.messages.map(msg =>
                msg.role === 'user' ? (
                  <div key={msg.id} className="chat-rc-bubble" aria-label="我">
                    {msg.content}
                  </div>
                ) : (
                  <div
                    key={msg.id}
                    className={`chat-rc-bot-reply${msg.status === 'error' ? ' is-error' : ''}`}
                  >
                    <div className="chat-rc-who">
                      <strong>{botDisplayName}</strong>
                      <time>{formatTimelineClock(msg.createdAt)}</time>
                    </div>
                    <div className="chat-rc-bot-text">
                      <BotMarkdown content={msg.content}/>
                    </div>
                  </div>
                ),
              )}
            </section>
          );
        }

        const record = item.record;
        const isLatest = record.id === latestSuggestionId;
        const isExpanded = isSuggestionRoundExpanded(
          record.id,
          latestSuggestionId,
          expandedRoundsById,
        );
        const revisionOf = record.metadata?.revisionOf;
        const isRevision = Boolean(revisionOf);
        const customIntent = record.userIntent.trim();
        const userLabel =
          customIntent ||
          (record.metadata?.metrics?.deepMode ? '深度策略重拟' : '生成双语回复建议');
        const clockTime = formatTimelineClock(record.createdAt);
        const lineCount = countSuggestionDisplayLines(record);
        const sourceExists = Boolean(revisionOf && suggestionsById.has(revisionOf.suggestionId));
        const revDisplayNumber = isRevision
          ? resolveRevisionDisplayNumber(record, suggestionsById)
          : 1;

        return (
          <section
            key={record.id}
            className={`chat-rc-exchange chat-bot-turn${isLatest ? ' is-latest' : ''}`}
            data-timeline-kind={isRevision ? 'revision' : 'suggestion'}
            data-suggestion-id={record.id}
          >
            {!isLatest && (
              <button
                type="button"
                className="chat-rc-peek"
                aria-expanded={isExpanded}
                onClick={() => onToggleRound(record.id, !isExpanded)}
              >
                {isExpanded ? <LinearChevronDownIcon size={14}/> : <LinearChevronRightIcon size={14}/>}
                <span className="chat-rc-peek-text">
                  <strong>你</strong>　{userLabel}
                </span>
                {!isRevision && lineCount > 0 && (
                  <span className="chat-rc-count">{lineCount} 句</span>
                )}
                {clockTime && <time>{clockTime}</time>}
              </button>
            )}

            {isExpanded && (
              <>
                {isRevision && revisionOf && (
                  <div className="chat-rc-original chat-rc-ref">
                    {formatRevisionRefSummary(revisionOf)}
                  </div>
                )}
                {(isLatest || isRevision) && (
                  <div
                    className={`chat-rc-bubble${customIntent ? '' : ' is-trigger'}`}
                    aria-label="我"
                  >
                    {userLabel}
                  </div>
                )}
                <div className="chat-rc-who">
                  <strong>{botDisplayName}</strong>
                  {clockTime && <time>{clockTime}</time>}
                </div>
                {isRevision && (
                  <div className="chat-rc-revheading">只改了这一句</div>
                )}
                <ChatSuggestionResultBlock
                  visibleSuggestion={record}
                  isRevision={isRevision}
                  revisionDisplayNumber={revDisplayNumber}
                  canGenerate={canTriggerCardAction}
                  isGenerating={isGenerating}
                  canShowFillAction={canShowFillAction}
                  canFillQuickReplyTarget={canFillQuickReplyTarget}
                  usePrimaryGenerateBtn={usePrimaryGenerateBtn}
                  activeFill={activeFill}
                  copiedFieldKey={copiedFieldKey}
                  usedLinesByKey={usedLinesByKey}
                  justUsedKey={justUsedKey}
                  inlineActionFailure={inlineActionFailure}
                  collapsedGroups={collapsedGroups}
                  activeDeckByGroup={activeDeckByGroup}
                  openMoreGroupKey={openMoreGroupKey}
                  onToggleGroup={onToggleGroup}
                  onSelectDeckIndex={onSelectDeckIndex}
                  onToggleMoreMenu={onToggleMoreMenu}
                  onQuoteLine={onQuoteLine}
                  onTriggerGenerate={onTriggerGenerate}
                  onCopyField={onCopyField}
                  onCopyOption={onCopyOption}
                  onFillOption={onFillOption}
                  onRetryInlineAction={onRetryInlineAction}
                />
                {isRevision && revisionOf && (
                  sourceExists ? (
                    <button
                      type="button"
                      className="chat-rc-back-link"
                      onClick={() => onJumpToRevisionSource(revisionOf)}
                    >
                      返回原版
                    </button>
                  ) : (
                    <span className="chat-rc-ref-missing">原版已超出近期历史</span>
                  )
                )}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
