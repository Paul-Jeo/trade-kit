import {
  CaretDown,
  CaretUp,
  CheckCircle,
  ShieldCheck,
  XCircle,
} from '@phosphor-icons/react';
import type {OutreachGate} from '../prospect-types';
import {outreachGateLabel, type OutreachGateSummary} from './outreach-state';

function OutreachGateList({
  gates,
  compact,
}: {
  gates: readonly OutreachGate[];
  compact: boolean;
}) {
  return (
    <ul className={`prospecting-gate-list${compact ? ' is-compact' : ''}`}>
      {gates.map(gate => (
        <li
          key={gate.code}
          className="prospecting-gate-item"
          data-gate-code={gate.code}
          data-gate-status={gate.status}
        >
          <div className="prospecting-gate-item-body">
            <strong className={gate.status === 'blocked' ? 'is-blocked' : undefined}>
              {gate.status === 'passed' ? (
                <CheckCircle size={13} weight="fill" aria-hidden="true"/>
              ) : (
                <XCircle size={13} weight="fill" aria-hidden="true"/>
              )}
              {outreachGateLabel(gate.code)}
            </strong>
            <span>{gate.reason}</span>
          </div>
          <span
            className={`prospecting-chip ${
              gate.status === 'passed' ? 'is-ok' : 'is-danger'
            }`}
          >
            {gate.status === 'passed' ? '通过' : '阻断'}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function OutreachGateTopStrip({
  gates,
  summary,
  expanded,
  onToggle,
}: {
  gates: readonly OutreachGate[];
  summary: OutreachGateSummary;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="prospecting-gate-topstrip" aria-label="发前确定性门禁摘要">
      <div className="prospecting-gate-topstrip-head">
        <div className="prospecting-gate-topstrip-summary">
          <ShieldCheck size={14} aria-hidden="true"/>
          <strong>发前确定性门禁</strong>
          <span
            className={`prospecting-chip prospecting-num ${
              summary.allPassed ? 'is-ok' : 'is-danger'
            }`}
          >
            {summary.passed}/{summary.total} 通过
          </span>
          {!summary.allPassed &&
            summary.blockers.slice(0, 2).map(g => (
              <span key={g.code} className="prospecting-chip is-danger">
                阻断 · {outreachGateLabel(g.code)}
              </span>
            ))}
        </div>
        <button
          type="button"
          className="btn quiet prospecting-sm-btn"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {expanded ? (
            <>
              收起门禁明细
              <CaretUp size={12} aria-hidden="true"/>
            </>
          ) : (
            <>
              展开全部 {summary.total} 项
              <CaretDown size={12} aria-hidden="true"/>
            </>
          )}
        </button>
      </div>

      {expanded && <OutreachGateList gates={gates} compact/>}
    </div>
  );
}

export function OutreachGateColumn({
  gates,
  summary,
}: {
  gates: readonly OutreachGate[];
  summary: OutreachGateSummary;
}) {
  return (
    <aside className="prospecting-gate-col" aria-label="发前确定性门禁核查">
      <div className="prospecting-drawer-head">
        <span className="prospecting-drawer-title">
          <ShieldCheck size={15} aria-hidden="true"/>
          发前确定性门禁
        </span>
        <span
          className={`prospecting-num prospecting-gate-ratio ${
            summary.allPassed ? 'is-ok' : 'is-danger'
          }`}
        >
          {summary.passed}/{summary.total}
        </span>
      </div>

      <div className="prospecting-gate-scroll">
        <OutreachGateList gates={gates} compact={false}/>

        {summary.onlyMissingContactBlocked && (
          <p className="prospecting-gate-note">
            当前仅缺收件身份或已核实邮箱：允许保存为内部草稿，仅阻断对外定稿与登记已联系。
          </p>
        )}

        <p className="prospecting-gate-policy">
          复制与本地邮箱打开均不改变联系状态；手工发出后点击「登记为已手工联系」才会进入 +3 / +7 工作日跟进。
        </p>
      </div>
    </aside>
  );
}
