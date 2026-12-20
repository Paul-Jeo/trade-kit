import {Component, type ErrorInfo, type ReactNode} from 'react';
import {WarningCircle} from '@phosphor-icons/react';
import {
  ERROR_BOUNDARY_COPY,
  errorBoundaryStateFromError,
  initialErrorBoundaryState,
  shouldResetErrorBoundary,
  type ErrorBoundaryState,
} from './error-boundary-state.ts';

export interface ErrorBoundaryProps {
  children?: ReactNode;
  resetKey?: string;
  scope?: 'app' | 'route';
  onGoHome?: () => void;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = initialErrorBoundaryState();

  static getDerivedStateFromError(): ErrorBoundaryState {
    return errorBoundaryStateFromError();
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[Vela ErrorBoundary]', error, info.componentStack);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (shouldResetErrorBoundary(this.state, prevProps.resetKey, this.props.resetKey)) {
      this.setState(initialErrorBoundaryState());
    }
  }

  handleRetry = () => {
    this.setState(initialErrorBoundaryState());
  };

  handleGoHome = () => {
    this.setState(initialErrorBoundaryState());
    if (this.props.onGoHome) {
      this.props.onGoHome();
      return;
    }
    if (typeof window !== 'undefined' && window.location) {
      window.location.assign('/');
    }
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children ?? null;
    }

    const scope = this.props.scope ?? 'route';
    const content = (
      <section className="panel error-boundary-panel" role="alert">
        <WarningCircle size={28} className="error-boundary-icon" aria-hidden="true"/>
        {scope === 'app' ? <h1>{ERROR_BOUNDARY_COPY.title}</h1> : <h2>{ERROR_BOUNDARY_COPY.title}</h2>}
        <p>{ERROR_BOUNDARY_COPY.description}</p>
        <div className="error-boundary-actions">
          <button type="button" className="btn primary" onClick={this.handleRetry}>
            {ERROR_BOUNDARY_COPY.retryLabel}
          </button>
          <button type="button" className="btn" onClick={this.handleGoHome}>
            {ERROR_BOUNDARY_COPY.homeLabel}
          </button>
        </div>
      </section>
    );

    if (scope === 'app') {
      return <main className="account-screen">{content}</main>;
    }
    return <div className="page">{content}</div>;
  }
}
