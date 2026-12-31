import type {ScopedRunningTurn} from '../shared/bot-turns';
import {BotMarkdown} from '../shared/BotMarkdown';
import {LinearChevronDownIcon, LinearChevronRightIcon} from '../shared/LinearIcons';
import {
  ChatSuggestionResultBlock,
  ReplyCardsDeckBlock,
  type ReplyCardActionPayload,
  type ReplyCardQuotePayload,
} from './ChatSuggestionResultBlock';
import {
  cardScopeIdForBotBlock,
  countSuggestionDisplayLines,
  findRevisionSourceLocation,
  formatTimelineClock,
  isCardsRoundExpanded,
  streamTurnMessageId,
  type ChatReplyCardQuoteTarget,
  type ReplyCardInlineFailure,
  type RevisionSourceLocation,
  type UnifiedBotTimelineItem,
  type UsedReplyLinesMap,
} from './chat-reply-cards-state';
import {
  parseReplyCardsMarkdown,
  parseRevisionDisplayPrompt,
} from './reply-cards-markdown';

export function ChatBotTimeline({
  timelineItems,
  latestCardsRoundId,
  runningTurn,
  botDisplayName,
  preferredTargetLang,
  expandedRoundsById,
  collapsedGroups,
  activeDeckByGroup,
  openMoreGroupKey,
  canQuote,
  isGenerating,
  canShowFillAction,
  canFillQuickReplyTarget,
  activeFill,
  copiedFieldKey,
  usedLinesByKey,
  justUsedKey,
  inlineActionFailure,
  revisionOriginByUserMsgId,
  onToggleRound,
  onToggleGroup,
  onSelectDeckIndex,
  onToggleMoreMenu,
  onQuoteBotCard,
  onQuoteLegacyCard,
  onJumpToRevisionSource,
  onCopyField,
  onCopyCard,
  onFillCard,
  onRetryInlineAction,
  onCancelRunningTurn,
}: {
  timelineItems: readonly UnifiedBotTimelineItem[];
  latestCardsRoundId: string | null;
  runningTurn: ScopedRunningTurn | null;
  botDisplayName: string;
  preferredTargetLang?: string;
  expandedRoundsById: Readonly<Record<string, boolean>>;
  collapsedGroups: Readonly<Record<string, boolean>>;
  activeDeckByGroup: Readonly<Record<string, number>>;
  openMoreGroupKey: string;
  canQuote: boolean;
  isGenerating: boolean;
  canShowFillAction: boolean;
  canFillQuickReplyTarget: boolean;
  activeFill: {kind: 'suggestion' | 'quickReply'; key: string} | null;
  copiedFieldKey: string;
  usedLinesByKey: UsedReplyLinesMap;
  justUsedKey: string;
  inlineActionFailure: ReplyCardInlineFailure | null;
  revisionOriginByUserMsgId: Readonly<Record<string, ChatReplyCardQuoteTarget>>;
  onToggleRound: (roundId: string, nextExpanded: boolean) => void;
  onToggleGroup: (groupKey: string) => void;
  onSelectDeckIndex: (groupKey: string, nextIndex: number, focusSelector?: string) => void;
  onToggleMoreMenu: (groupKey: string) => void;
  onQuoteBotCard: (params: {
    messageId: string;
    blockIndex: number;
    createdAt: string;
    payload: ReplyCardQuotePayload;
  }) => void;
  onQuoteLegacyCard: (params: {
    suggestionId: string;
    createdAt: string;
    payload: ReplyCardQuotePayload;
  }) => void;
  onJumpToRevisionSource: (location: RevisionSourceLocation) => void;
  onCopyField: (fieldKey: string, text: string, label: string) => void;
  onCopyCard: (payload: ReplyCardActionPayload) => void;
  onFillCard: (payload: ReplyCardActionPayload) => void;
  onRetryInlineAction: (failure: ReplyCardInlineFailure) => void;
  onCancelRunningTurn: (chatId: string) => void;
}) {
  function renderBotAssistantSegments(params: {
    messageId: string;
    createdAt: string;
    content: string;
    streaming: boolean;
    revisionDisplayNumber?: number;
    isRevisionExchange?: boolean;
  }) {
    const {
      messageId,
      createdAt,
      content,
      streaming,
      revisionDisplayNumber = 1,
      isRevisionExchange = false,
    } = params;
    const segments = parseReplyCardsMarkdown(content, {streaming});
    if (segments.length === 0) return null;

    return (
      <div className="chat-rc-segments">
        {segments.map((seg, idx) => {
          if (seg.kind === 'markdown') {
            return (
              <div key={`${messageId}:md:${idx}`} className="chat-rc-bot-text">
                <BotMarkdown content={seg.content}/>
              </div>
            );
          }

          if (seg.kind === 'reply-cards-loading') {
            return (
              <div
                key={`${messageId}:loading:${seg.blockIndex}`}
                className="chat-rc-loading-card"
                role="status"
                aria-live="polite"
                data-reply-cards-loading="true"
              >
                <div className="chat-rc-loading-head">
                  <span className="chat-bot-spinner" aria-hidden="true"/>
                  <span>正在整理双语回复卡…</span>
                </div>
                <div className="chat-rc-skeleton" aria-hidden="true"/>
                <div className="chat-rc-skeleton is-short" aria-hidden="true"/>
              </div>
            );
          }

          if (seg.kind === 'reply-cards-fallback') {
            return (
              <div
                key={`${messageId}:fallback:${seg.blockIndex}`}
                className="chat-rc-fallback-card"
                role="note"
              >
                <div className="chat-rc-fallback-head">双语卡片格式异常，已保留可读内容</div>
                <div className="chat-rc-fallback-body pre-wrap">{seg.fallbackText || seg.raw}</div>
              </div>
            );
          }

          const cardScopeId = cardScopeIdForBotBlock(messageId, seg.blockIndex);
          const singleRevisedCard =
            isRevisionExchange &&
            seg.data.options.length === 1 &&
            seg.data.options[0].lines.length === 1;

          return (
            <div key={cardScopeId} className="chat-rc-inline-cards">
              {singleRevisedCard && (
                <div className="chat-rc-revheading">只改了这一句</div>
              )}
              <ReplyCardsDeckBlock
                cardScopeId={cardScopeId}
                options={seg.data.options}
                targetLang={preferredTargetLang}
                diagnosis={seg.data.diagnosis}
                unverifiedItems={seg.data.unverifiedItems}
                isRevision={singleRevisedCard}
                revisionDisplayNumber={revisionDisplayNumber}
                canQuote={canQuote && !streaming}
                isGenerating={isGenerating}
                canShowFillAction={canShowFillAction}
                canFillQuickReplyTarget={canFillQuickReplyTarget}
                activeFill={activeFill}
                usedLinesByKey={usedLinesByKey}
                justUsedKey={justUsedKey}
                inlineActionFailure={inlineActionFailure}
                collapsedGroups={collapsedGroups}
                activeDeckByGroup={activeDeckByGroup}
                openMoreGroupKey={openMoreGroupKey}
                onToggleGroup={onToggleGroup}
                onSelectDeckIndex={onSelectDeckIndex}
                onToggleMoreMenu={onToggleMoreMenu}
                onQuoteLine={payload =>
                  onQuoteBotCard({
                    messageId,
                    blockIndex: seg.blockIndex,
                    createdAt,
                    payload,
                  })
                }
                onCopyCard={onCopyCard}
                onFillCard={onFillCard}
                onRetryInlineAction={onRetryInlineAction}
              />
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="chat-rc-flow" aria-live="polite">
      {timelineItems.map((item, exchangeIndex) => {
        if (item.kind === 'legacySuggestion') {
          const record = item.record;
          const isLatest = item.id === latestCardsRoundId && !runningTurn;
          const isExpanded = isCardsRoundExpanded(item.id, latestCardsRoundId, expandedRoundsById);
          const customIntent = record.userIntent.trim();
          const userLabel =
            customIntent ||
            (record.metadata?.metrics?.deepMode ? '深度策略重拟' : '历史双语回复建议');
          const clockTime = formatTimelineClock(record.createdAt);
          const lineCount = countSuggestionDisplayLines(record);

          return (
            <section
              key={item.id}
              className={`chat-rc-exchange chat-bot-turn${isLatest ? ' is-latest' : ''}`}
              data-timeline-kind="legacy-suggestion"
              data-suggestion-id={record.id}
            >
              {!isLatest && (
                <button
                  type="button"
                  className="chat-rc-peek"
                  aria-expanded={isExpanded}
                  onClick={() => onToggleRound(item.id, !isExpanded)}
                >
                  {isExpanded ? <LinearChevronDownIcon size={14}/> : <LinearChevronRightIcon size={14}/>}
                  <span className="chat-rc-peek-text">
                    <strong>你</strong>　{userLabel}
                  </span>
                  {lineCount > 0 && <span className="chat-rc-count">{lineCount} 句</span>}
                  {clockTime && <time>{clockTime}</time>}
                </button>
              )}

              {isExpanded && (
                <>
                  {isLatest && (
                    <div
                      className={`chat-rc-bubble${customIntent ? '' : ' is-trigger'}`}
                      aria-label="我"
                    >
                      {userLabel}
                    </div>
                  )}
                  <div className="chat-rc-who">
                    <strong>{botDisplayName}</strong>
                    <span className="chat-rc-legacy-tag">历史记录</span>
                    {clockTime && <time>{clockTime}</time>}
                  </div>
                  <ChatSuggestionResultBlock
                    visibleSuggestion={record}
                    canQuote={canQuote}
                    isGenerating={isGenerating}
                    canShowFillAction={canShowFillAction}
                    canFillQuickReplyTarget={canFillQuickReplyTarget}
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
                    onQuoteLine={payload =>
                      onQuoteLegacyCard({
                        suggestionId: record.id,
                        createdAt: record.createdAt,
                        payload,
                      })
                    }
                    onCopyField={onCopyField}
                    onCopyCard={onCopyCard}
                    onFillCard={onFillCard}
                    onRetryInlineAction={onRetryInlineAction}
                  />
                </>
              )}
            </section>
          );
        }

        const userMsg = item.messages.find(m => m.role === 'user') ?? null;
        const assistantMsgs = item.messages.filter(m => m.role !== 'user');
        const parsedRevision = userMsg ? parseRevisionDisplayPrompt(userMsg.content) : null;
        const isRevisionExchange = Boolean(parsedRevision);
        const explicitTarget = userMsg ? (revisionOriginByUserMsgId[userMsg.id] ?? null) : null;
        const revisionSourceLoc = parsedRevision
          ? findRevisionSourceLocation({
              exchangeIndex,
              timelineItems,
              userMessageContent: userMsg!.content,
              explicitTarget,
            })
          : null;

        const isLatestCards = item.hasReplyCards && item.id === latestCardsRoundId;
        const canCollapseCardsRound = item.hasReplyCards && !isLatestCards;
        const isExpanded = !canCollapseCardsRound
          ? true
          : isCardsRoundExpanded(item.id, latestCardsRoundId, expandedRoundsById);

        const peekLabel = parsedRevision
          ? parsedRevision.request
          : userMsg?.content.trim() || '双语回复方案';
        const clockTime = formatTimelineClock(item.createdAt);

        return (
          <section
            key={item.id}
            className={`chat-rc-exchange${isLatestCards ? ' is-latest' : ''}`}
            data-timeline-kind={isRevisionExchange ? 'revision' : 'bot'}
            data-exchange-id={item.id}
          >
            {canCollapseCardsRound && (
              <button
                type="button"
                className="chat-rc-peek"
                aria-expanded={isExpanded}
                onClick={() => onToggleRound(item.id, !isExpanded)}
              >
                {isExpanded ? <LinearChevronDownIcon size={14}/> : <LinearChevronRightIcon size={14}/>}
                <span className="chat-rc-peek-text">
                  <strong>你</strong>　{peekLabel}
                </span>
                {!isRevisionExchange && item.replyCardLineCount > 0 && (
                  <span className="chat-rc-count">{item.replyCardLineCount} 句</span>
                )}
                {clockTime && <time>{clockTime}</time>}
              </button>
            )}

            {isExpanded && (
              <>
                {userMsg && (
                  parsedRevision ? (
                    <>
                      <div className="chat-rc-original chat-rc-ref">
                        {parsedRevision.sourceTime
                          ? `引用 ${parsedRevision.sourceTime} 的第 ${parsedRevision.displayNumber} 句`
                          : `引用原第 ${parsedRevision.displayNumber} 句`}
                        {' · '}
                        {parsedRevision.foreignText}
                      </div>
                      <div className="chat-rc-bubble" aria-label="我">
                        {parsedRevision.request}
                      </div>
                    </>
                  ) : (
                    (!canCollapseCardsRound || isRevisionExchange) && (
                      <div className="chat-rc-bubble" aria-label="我">
                        {userMsg.content}
                      </div>
                    )
                  )
                )}

                {assistantMsgs.map(msg => (
                  <div
                    key={msg.id}
                    className={`chat-rc-bot-reply${msg.status === 'error' ? ' is-error' : ''}`}
                  >
                    <div className="chat-rc-who">
                      <strong>{botDisplayName}</strong>
                      <time>{formatTimelineClock(msg.createdAt)}</time>
                    </div>
                    {renderBotAssistantSegments({
                      messageId: msg.id,
                      createdAt: msg.createdAt,
                      content: msg.content,
                      streaming: false,
                      revisionDisplayNumber: parsedRevision?.displayNumber ?? 1,
                      isRevisionExchange,
                    })}
                  </div>
                ))}

                {isRevisionExchange && assistantMsgs.length > 0 && (
                  revisionSourceLoc ? (
                    <button
                      type="button"
                      className="chat-rc-back-link"
                      onClick={() => onJumpToRevisionSource(revisionSourceLoc)}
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

      {runningTurn && (
        <section
          className="chat-rc-exchange is-running"
          data-timeline-kind="running"
          role="status"
          aria-live="polite"
        >
          <div className="chat-rc-who">
            <strong>{botDisplayName}</strong>
            <span className="chat-rc-running-status">
              <span className="chat-bot-spinner" aria-hidden="true"/>
              <span>{runningTurn.status}</span>
            </span>
            <button
              type="button"
              className="chat-rp-mini-btn"
              onClick={() => onCancelRunningTurn(runningTurn.chatId)}
            >
              停止
            </button>
          </div>
          {runningTurn.toolCalls.length > 0 && (
            <div className="chat-rc-tool-chips">
              {runningTurn.toolCalls.map((tc, idx) => (
                <span
                  key={`${tc.name}:${idx}`}
                  className={`chat-rc-tool-chip is-${tc.status}`}
                >
                  {tc.label}
                </span>
              ))}
            </div>
          )}
          {runningTurn.streamText && (() => {
            const lastItem = timelineItems.at(-1);
            const pendingUser =
              lastItem?.kind === 'botExchange' &&
              lastItem.messages.length === 1 &&
              lastItem.messages[0].role === 'user'
                ? parseRevisionDisplayPrompt(lastItem.messages[0].content)
                : null;
            return renderBotAssistantSegments({
              messageId: streamTurnMessageId(runningTurn.chatId, runningTurn.turnGen),
              createdAt: new Date().toISOString(),
              content: runningTurn.streamText,
              streaming: true,
              revisionDisplayNumber: pendingUser?.displayNumber ?? 1,
              isRevisionExchange: Boolean(pendingUser),
            });
          })()}
        </section>
      )}
    </div>
  );
}
