import {useEffect, useRef, useState, type KeyboardEvent} from 'react';
import {ArrowSquareIn, CaretDown, CaretUp, Check} from '@phosphor-icons/react';
import {LinearCopyIcon, LinearTranslateIcon} from '../shared/LinearIcons';
import type {DesktopFillComposerResult} from '../chat-desktop-bridge';
import {CHAT_PLATFORMS, DEFAULT_CHAT_PLATFORM, type ChatPlatform} from '../chat-types';
import {Btn, isImeComposing} from '../shared/ui';
import {SilentDraft} from './SilentDraft';
import {evaluateFillComposerResult, getDesktopFillComposer} from './chat-desktop-state';
import {
  shouldApplyCopyOutcome,
  visibleDraftResult,
  type CopyActionToken,
  type ThreadDraftState,
} from './chat-translate-state';
import {
  CHAT_FOREIGN_LANGUAGE_OPTIONS,
  MAX_DRAFT_CODE_POINTS,
  chatLanguageLabel,
  countCodePoints,
  type ChatForeignLanguage,
} from './chat-utils';

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for non-HTTPS local preview contexts.
    }
  }
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  area.style.pointerEvents = 'none';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(area);
  }
  return ok;
}

export function ChatTranslateBar({
  platform = DEFAULT_CHAT_PLATFORM,
  threadId,
  peerJid,
  draft,
  targetLang,
  canFillDesktopComposer,
  onFillDesktopComposer,
  compact = false,
  collapsed = false,
  statusHint = '',
  onToggleCollapse,
  onTextChange,
  onTargetLangChange,
  onClear,
  onTranslate,
  onNotify,
}: {
  platform?: ChatPlatform;
  threadId: string;
  peerJid: string;
  draft: ThreadDraftState;
  targetLang: ChatForeignLanguage;
  canFillDesktopComposer: boolean;
  onFillDesktopComposer?: (params: {
    peerJid: string;
    text: string;
    targetLang?: string;
  }) => Promise<DesktopFillComposerResult | null>;
  compact?: boolean;
  collapsed?: boolean;
  statusHint?: string;
  onToggleCollapse?: () => void;
  onTextChange: (text: string) => void;
  onTargetLangChange: (lang: ChatForeignLanguage) => void;
  onClear: () => void;
  onTranslate: () => void;
  onNotify: (toast: {text: string; kind?: 'info' | 'success' | 'error'}) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [filling, setFilling] = useState(false);
  const mountedRef = useRef(true);
  const copySeqRef = useRef(0);
  const fillSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeResult = visibleDraftResult(draft, targetLang);
  const translatedText = activeResult?.translatedText ?? '';
  const codePoints = countCodePoints(draft.text);
  const overLimit = codePoints > MAX_DRAFT_CODE_POINTS;
  const nearLimit = !overLimit && codePoints >= 3600;
  const canSubmit = !draft.translating && !!draft.text.trim() && !overLimit;
  const desktopFillFn = canFillDesktopComposer ? getDesktopFillComposer() : null;
  const targetLangLabel = chatLanguageLabel(targetLang) || targetLang;

  const latestRef = useRef({
    threadId,
    draftVersion: draft.version,
    targetLang,
    translatedText,
  });
  latestRef.current = {
    threadId,
    draftVersion: draft.version,
    targetLang,
    translatedText,
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      copySeqRef.current += 1;
      fillSeqRef.current += 1;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    copySeqRef.current += 1;
    fillSeqRef.current += 1;
    setCopied(false);
    setFilling(false);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [threadId, draft.version, targetLang, translatedText]);

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeComposing(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (canSubmit) onTranslate();
    }
  }

  async function handleCopy() {
    if (!activeResult) return;
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopied(false);
    const token: CopyActionToken = {
      threadId,
      draftVersion: draft.version,
      targetLang: activeResult.targetLang,
      translatedText: activeResult.translatedText,
      copySeq: ++copySeqRef.current,
    };
    const ok = await copyTextToClipboard(token.translatedText);
    if (
      !shouldApplyCopyOutcome(token, {
        mounted: mountedRef.current,
        ...latestRef.current,
        latestCopySeq: copySeqRef.current,
      })
    ) {
      return;
    }
    if (!ok) {
      setCopied(false);
      onNotify({text: '复制失败，请手动选中复制。', kind: 'error'});
      return;
    }
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      if (mountedRef.current && copySeqRef.current === token.copySeq) {
        setCopied(false);
      }
    }, 1800);
    onNotify({text: '已复制外语译文', kind: 'success'});
  }

  async function handleFillDesktop() {
    const cleanPeerJid = peerJid.trim();
    if ((!onFillDesktopComposer && !desktopFillFn) || !activeResult || filling) return;
    if (!cleanPeerJid) {
      onNotify({text: `请先选择 ${CHAT_PLATFORMS[platform]} 会话`, kind: 'error'});
      return;
    }
    const token: CopyActionToken = {
      threadId,
      draftVersion: draft.version,
      targetLang: activeResult.targetLang,
      translatedText: activeResult.translatedText,
      copySeq: ++fillSeqRef.current,
    };
    setFilling(true);
    try {
      const result = onFillDesktopComposer
        ? await onFillDesktopComposer({
            peerJid: cleanPeerJid,
            text: token.translatedText,
            targetLang: token.targetLang,
          })
        : desktopFillFn
          ? await desktopFillFn({
              peerJid: cleanPeerJid,
              text: token.translatedText,
              targetLang: token.targetLang,
            })
          : null;
      if (
        result === null ||
        !shouldApplyCopyOutcome(token, {
          mounted: mountedRef.current,
          ...latestRef.current,
          latestCopySeq: fillSeqRef.current,
        })
      ) {
        return;
      }
      const outcome = evaluateFillComposerResult(result);
      onNotify(outcome.toast);
    } catch {
      if (
        !shouldApplyCopyOutcome(token, {
          mounted: mountedRef.current,
          ...latestRef.current,
          latestCopySeq: fillSeqRef.current,
        })
      ) {
        return;
      }
      onNotify({text: '未能填入发送框，请改用复制。', kind: 'error'});
    } finally {
      if (mountedRef.current && fillSeqRef.current === token.copySeq) {
        setFilling(false);
      }
    }
  }

  if (compact && collapsed && onToggleCollapse) {
    return (
      <section className="chat-translate-bar is-compact is-collapsed" aria-label="发件翻译草稿">
        <div className="chat-translate-collapsed-strip">
          <LinearTranslateIcon size={14} className="chat-translate-collapsed-icon"/>
          <span className="chat-translate-collapsed-title">
            中文草稿译外语 · {targetLangLabel}
          </span>
          {draft.text.trim() && (
            <span className="chat-translate-collapsed-preview">{draft.text.trim()}</span>
          )}
          <Btn quiet className="chat-translate-collapse-btn" onClick={onToggleCollapse}>
            <CaretUp size={13} aria-hidden/>
            展开
          </Btn>
        </div>
      </section>
    );
  }

  const showPreviewBand = Boolean(activeResult || draft.translating);

  return (
    <section
      className={`chat-translate-bar${compact ? ' is-compact' : ' is-card-mode'}`}
      aria-label="发件翻译草稿"
    >
      <SilentDraft key={threadId} threadId={threadId} disabled={!!draft.text || draft.translating} onLoad={onTextChange}/>
      <div className="chat-composer-card">
        {showPreviewBand && (
          <div className="chat-translate-result" aria-live="polite">
            <div className="chat-translate-result-head">
              <span className="chat-translate-result-label">
                {draft.translating
                  ? `正在译为${targetLangLabel}…`
                  : `外语译文 · ${chatLanguageLabel(activeResult?.targetLang) || targetLangLabel}`}
              </span>
              {activeResult && !draft.translating && (
                <div className="chat-translate-result-actions">
                  <Btn quiet onClick={() => void handleCopy()}>
                    {copied ? <Check size={14} aria-hidden/> : <LinearCopyIcon size={14}/>}
                    {copied ? '已复制' : '复制外语'}
                  </Btn>
                  {desktopFillFn && (
                    <Btn
                      quiet
                      disabled={filling || !peerJid.trim()}
                      onClick={() => void handleFillDesktop()}
                    >
                      <ArrowSquareIn size={14} aria-hidden/>
                      {filling ? '填入中…' : '填入发送框'}
                    </Btn>
                  )}
                </div>
              )}
            </div>

            {activeResult && !draft.translating && (
              <>
                <div className="chat-translate-foreign pre-wrap">{activeResult.translatedText}</div>
                {activeResult.backTranslation && (
                  <div className="chat-translate-back">
                    <span className="chat-translate-back-label">中文回译</span>
                    <div className="chat-translate-back-text pre-wrap">
                      {activeResult.backTranslation}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {draft.error && (
          <div className="chat-translate-error" role="alert">
            <span>{draft.error}</span>
            <Btn quiet disabled={!canSubmit} onClick={onTranslate}>
              重试
            </Btn>
          </div>
        )}

        <div className="chat-translate-composer">
          <textarea
            className="chat-translate-input"
            rows={compact ? 1 : 2}
            value={draft.text}
            onChange={e => onTextChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="输入中文草稿，Enter 译为外语，Shift+Enter 换行…"
            aria-label="输入中文草稿"
          />

          <div className="chat-translate-controls">
            <div className="chat-translate-controls-left">
              <select
                className="chat-translate-lang-select"
                aria-label="目标外语"
                value={targetLang}
                onChange={e => onTargetLangChange(e.target.value as ChatForeignLanguage)}
              >
                {CHAT_FOREIGN_LANGUAGE_OPTIONS.map(option => (
                  <option key={option.code} value={option.code}>
                    译为{option.label}
                  </option>
                ))}
              </select>

              {codePoints > 0 && (
                <span
                  className={`chat-translate-count${overLimit ? ' is-over' : nearLimit ? ' is-near' : ''}`}
                  aria-live={overLimit ? 'polite' : undefined}
                >
                  {overLimit
                    ? `${codePoints} / ${MAX_DRAFT_CODE_POINTS}，已超出上限`
                    : `${codePoints} / ${MAX_DRAFT_CODE_POINTS}`}
                </span>
              )}

              {statusHint && (
                <span className="chat-translate-count" role="status">
                  {statusHint}
                </span>
              )}
            </div>

            <div className="chat-translate-controls-right">
              {compact && onToggleCollapse && (
                <Btn quiet onClick={onToggleCollapse}>
                  <CaretDown size={13} aria-hidden/>
                  收起
                </Btn>
              )}
              {draft.text.length > 0 && (
                <Btn quiet disabled={draft.translating} onClick={onClear}>
                  清空
                </Btn>
              )}
              <Btn
                primary
                disabled={!canSubmit}
                onClick={onTranslate}
                title="译为外语（Enter）"
              >
                {draft.translating ? '翻译中…' : '译为外语'}
              </Btn>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
