import {useState} from 'react';
import type {BotMessageTrace, BotMessageTraceStep} from '../bot-types.ts';
import {formatVelaToolLabel} from '../bot-tools.ts';
import {LinearChevronDownIcon, LinearChevronRightIcon} from './LinearIcons.tsx';
import {
  formatTraceDurationMs,
  summarizeExecutionTrace,
  traceStepDurationMs,
} from './bot-trace-summary.ts';

export {summarizeExecutionTrace, type ExecutionTraceSummary} from './bot-trace-summary.ts';

export function BotExecutionTraceBar({
  trace,
  liveSteps,
  liveStatus,
}: {
  trace?: BotMessageTrace | null;
  liveSteps?: readonly BotMessageTraceStep[] | null;
  liveStatus?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const summary = summarizeExecutionTrace({trace, liveSteps, liveStatus});

  if (!summary) return null;

  const toneClass = summary.running
    ? 'is-running'
    : summary.hasError
      ? 'is-error'
      : 'is-done';

  return (
    <div className={`bot-trace-bar ${toneClass}`} data-execution-trace="true">
      <button
        type="button"
        className="bot-trace-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(prev => !prev)}
      >
        <span className={`bot-trace-dot ${toneClass}`} aria-hidden="true"/>
        <span className="bot-trace-summary bot-tabular">{summary.headline}</span>
        <span className="bot-trace-chevron" aria-hidden="true">
          {expanded ? <LinearChevronDownIcon size={12}/> : <LinearChevronRightIcon size={12}/>}
        </span>
      </button>

      {expanded && (
        <ol className="bot-trace-steps" aria-label="执行步骤详情">
          {summary.steps.map((step, idx) => {
            const dur = formatTraceDurationMs(traceStepDurationMs(step));
            const statusText = step.status === 'running' ? '进行中' : step.status === 'error' ? '失败' : '完成';
            return (
              <li key={`${step.name}-${idx}`} className={`bot-trace-step is-${step.status}`}>
                <span className="bot-trace-step-idx bot-tabular">{idx + 1}.</span>
                <span className="bot-trace-step-label">{step.label || formatVelaToolLabel(step.name)}</span>
                <span className="bot-trace-step-meta bot-tabular">
                  {statusText}
                  {dur ? ` · ${dur}` : ''}
                </span>
              </li>
            );
          })}
          {trace?.usage && (trace.usage.inputTokens > 0 || trace.usage.outputTokens > 0) && (
            <li className="bot-trace-usage bot-tabular">
              上下文 {trace.usage.inputTokens.toLocaleString()} / 输出 {trace.usage.outputTokens.toLocaleString()} tokens
            </li>
          )}
        </ol>
      )}
    </div>
  );
}
