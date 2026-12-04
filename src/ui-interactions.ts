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

export function isImeComposing(e: {nativeEvent?: {isComposing?: boolean}; keyCode?: number}) {
  return !!e.nativeEvent?.isComposing || e.keyCode === 229;
}

export function hasScrollTarget({hash, state}: {hash: string; state?: {focusField?: unknown; orderIssue?: unknown} | null}) {
  return !!(hash || state?.focusField || state?.orderIssue);
}
