export interface ErrorBoundaryState {
  hasError: boolean;
}

export const ERROR_BOUNDARY_COPY = {
  title: '页面遇到一点小问题',
  description: '已填写的草稿仍保留在本机，可以重试当前页面或返回首页。',
  retryLabel: '重试当前页面',
  homeLabel: '返回首页',
} as const;

export function initialErrorBoundaryState(): ErrorBoundaryState {
  return {hasError: false};
}

export function errorBoundaryStateFromError(): ErrorBoundaryState {
  return {hasError: true};
}

export function shouldResetErrorBoundary(
  state: ErrorBoundaryState,
  prevResetKey: string | undefined,
  nextResetKey: string | undefined,
): boolean {
  return state.hasError && prevResetKey !== nextResetKey;
}
