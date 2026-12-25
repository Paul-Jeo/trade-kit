export type Notification = {
  text: string;
  kind?: 'success' | 'error' | 'info';
  actionLabel?: string;
  onAction?: () => void;
};
export type Notify = (message: string | Notification) => void;

export function notification(message: string | Notification) {
  const {text, kind = 'success', actionLabel, onAction} = typeof message === 'string' ? {text: message} : message;
  const action = actionLabel && onAction ? {label: actionLabel, run: onAction} : undefined;
  return {text, kind, action, duration: action ? 5200 : 4200};
}

export function guardCrmNotify(notify: Notify, isAllowed: () => boolean = () => true): Notify {
  return (message) => {
    if (!isAllowed()) return;
    notify(message);
  };
}

export function isImeComposing(e: {nativeEvent?: {isComposing?: boolean}; keyCode?: number}) {
  return !!e.nativeEvent?.isComposing || e.keyCode === 229;
}

export function hasScrollTarget({hash, state}: {hash: string; state?: {focusField?: unknown; orderIssue?: unknown} | null}) {
  return !!(hash || state?.focusField || state?.orderIssue);
}

export function isEditableTarget(target: EventTarget | null) {
  const el = target as {tagName?: string; isContentEditable?: boolean} | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function shouldTriggerUndoShortcut(e: {key: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean; keyCode?: number; defaultPrevented?: boolean; target: EventTarget | null}) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return false;
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return false;
  if (e.key.toLowerCase() !== 'z') return false;
  return !isEditableTarget(e.target);
}

export function shouldBlockUnsavedNavigation(dirty: boolean, currentPathname: string, nextPathname: string) {
  if (!dirty) return false;
  const normalize = (pathname: string) => (pathname.replace(/\/+$/, '') || '/').toLowerCase();
  return !(normalize(currentPathname) === '/settings' && normalize(nextPathname) === '/settings');
}

export type HelpTipPlacement = {top: number; left: number; side: 'top' | 'bottom'};

export function isHelpTipAnchorVisible(
  anchor: {top: number; bottom: number; left: number; right: number; width: number; height: number},
  viewport: {width: number; height: number},
) {
  if (anchor.width <= 0 || anchor.height <= 0) return false;
  return anchor.bottom > 0 && anchor.top < viewport.height && anchor.right > 0 && anchor.left < viewport.width;
}

export function computeHelpTipPosition(
  anchor: {top: number; bottom: number; left: number; width: number},
  tip: {width: number; height: number},
  viewport: {width: number; height: number},
  gap = 8,
  margin = 12,
): HelpTipPlacement {
  const maxLeft = Math.max(margin, viewport.width - tip.width - margin);
  const preferredLeft = anchor.left - 12;
  const left = Math.round(Math.min(maxLeft, Math.max(margin, preferredLeft)));
  const fitsBelow = anchor.bottom + gap + tip.height <= viewport.height - margin;
  const fitsAbove = anchor.top - gap - tip.height >= margin;
  if (fitsBelow || !fitsAbove) {
    const maxTop = Math.max(margin, viewport.height - tip.height - margin);
    return {top: Math.round(Math.max(margin, Math.min(maxTop, anchor.bottom + gap))), left, side: 'bottom'};
  }
  return {top: Math.round(Math.max(margin, anchor.top - gap - tip.height)), left, side: 'top'};
}
