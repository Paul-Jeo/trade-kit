import {useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowSquareOut, BellRinging, Check, Play, WarningCircle, X} from '@phosphor-icons/react';
import type {BotDecisionRecord, BotOrchestrationPlan, BotQuickModule} from '../bot-types';
import {
  BOT_MODULE_LABELS,
  extractPlanIdFromDecision,
  formatPlanPermissionError,
  isBotPermissionError,
  resolveDecisionByRoute,
} from './bot-orchestration-state';
import {executeBotPlan, generateBotOperationId} from './bots-client';
import {Btn, Modal} from './ui';
import {readableError} from './ui-errors';
import {usePendingBotDecisions} from './usePendingBotDecisions';

export interface ModulePendingBadgeProps {
  module: BotQuickModule;
  objectId?: string;
  compact?: boolean;
  label?: string;
  onNotify?: (notice: {text: string; kind?: 'info' | 'success' | 'error'}) => void;
}

export function ModulePendingBadge({
  module,
  objectId,
  compact = false,
  label,
  onNotify,
}: ModulePendingBadgeProps) {
  const {count, decisions, loading, error, refresh, allowed} = usePendingBotDecisions(module, objectId);
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [itemError, setItemError] = useState<Record<string, string>>({});
  const [approvedPlans, setApprovedPlans] = useState<Record<string, BotOrchestrationPlan>>({});
  const opIdsRef = useRef<Map<string, string>>(new Map());

  if (!allowed) return null;
  if (count <= 0 && !open) return null;

  const moduleLabel = BOT_MODULE_LABELS[module];
  const badgeText = label ?? (compact ? `${count}` : `待你核准 ${count}`);

  const getOpId = (key: string): string => {
    const existing = opIdsRef.current.get(key);
    if (existing) return existing;
    const created = generateBotOperationId('dec');
    opIdsRef.current.set(key, created);
    return created;
  };

  async function handleResolve(decision: BotDecisionRecord, action: 'approve' | 'reject') {
    if (busyId) return;
    const opKey = `${decision.id}:${action}`;
    const opId = getOpId(opKey);
    setBusyId(decision.id);
    setItemError(prev => ({...prev, [decision.id]: ''}));
    try {
      const result = await resolveDecisionByRoute(
        {
          decisionId: decision.id,
          version: decision.version,
          payload: decision.payload,
        },
        action,
        opId,
      );
      opIdsRef.current.delete(opKey);
      if (result.route === 'plan' && result.plan.status === 'approved') {
        setApprovedPlans(prev => ({...prev, [decision.id]: result.plan}));
        onNotify?.({text: '编排计划已核准，可立即执行', kind: 'success'});
      } else {
        onNotify?.({
          text: action === 'approve' ? '已核准该事项' : '已驳回该事项',
          kind: 'success',
        });
      }
      await refresh();
    } catch (err) {
      setItemError(prev => ({
        ...prev,
        [decision.id]: isBotPermissionError(err)
          ? formatPlanPermissionError(err)
          : readableError(err instanceof Error ? err.message : '', '处理失败，请重试。'),
      }));
    } finally {
      setBusyId(null);
    }
  }

  async function handleExecutePlan(decisionId: string, planId: string) {
    if (busyId) return;
    setBusyId(decisionId);
    setItemError(prev => ({...prev, [decisionId]: ''}));
    try {
      const updated = await executeBotPlan(planId);
      setApprovedPlans(prev => ({...prev, [decisionId]: updated}));
      onNotify?.({
        text: updated.status === 'completed' ? '编排计划已执行完成' : '计划已执行，部分步骤待核对',
        kind: updated.status === 'completed' ? 'success' : 'info',
      });
      await refresh();
    } catch (err) {
      setItemError(prev => ({
        ...prev,
        [decisionId]: isBotPermissionError(err)
          ? formatPlanPermissionError(err)
          : readableError(err instanceof Error ? err.message : '', '执行计划失败，请到 Bots 工作台查看。'),
      }));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      {count > 0 && (
        <button
          type="button"
          className={`bot-pending-badge${compact ? ' is-compact' : ''}`}
          aria-label={`${moduleLabel}有 ${count} 条待审批事项`}
          title={`${moduleLabel}有 ${count} 条需要你确认的事项，点击查看`}
          data-pending-module={module}
          data-pending-count={count}
          onClick={() => setOpen(true)}
        >
          <BellRinging size={13} aria-hidden="true"/>
          <span className="bot-tabular">{badgeText}</span>
        </button>
      )}

      {open && (
        <Modal
          title={`${moduleLabel}待你核准`}
          subtitle={objectId ? '仅显示与当前对象相关的待审批事项' : `当前模块共有 ${count} 条待审批事项`}
          onClose={() => setOpen(false)}
        >
          {error && (
            <div className="bot-orch-alert is-danger" role="alert">
              <WarningCircle size={15} aria-hidden="true"/>
              <span>{error}</span>
              <Btn quiet onClick={() => void refresh()}>重试</Btn>
            </div>
          )}

          {loading && decisions.length === 0 ? (
            <p className="bot-orch-empty" role="status">正在读取待审批事项…</p>
          ) : decisions.length === 0 && Object.keys(approvedPlans).length === 0 ? (
            <p className="bot-orch-empty">当前没有待你核准的事项。</p>
          ) : (
            <ul className="bot-pending-modal-list">
              {decisions.map(decision => {
                const planId = extractPlanIdFromDecision(decision);
                const busy = busyId === decision.id;
                const err = itemError[decision.id];
                const title =
                  (typeof decision.payload?.topic === 'string' && decision.payload.topic.trim()) ||
                  decision.reason ||
                  (planId ? '总管编排计划' : 'Bot 提案');
                const botsHref = `/bots?bot=${encodeURIComponent(decision.botId)}&item=${encodeURIComponent(`decision:${decision.id}`)}`;
                return (
                  <li key={decision.id} className="bot-pending-modal-item">
                    <div className="bot-pending-modal-head">
                      <span className="bot-orch-pill is-warn">{planId ? '编排计划' : '待确认提案'}</span>
                      <Link className="bot-orch-link" to={botsHref} onClick={() => setOpen(false)}>
                        <span>去 Bots 处理</span>
                        <ArrowSquareOut size={12} aria-hidden="true"/>
                      </Link>
                    </div>
                    <strong className="bot-pending-modal-title">{title}</strong>
                    {decision.reason && decision.reason !== title && (
                      <p className="bot-pending-modal-desc">{decision.reason}</p>
                    )}
                    {err && (
                      <p className="bot-orch-inline-err" role="alert">
                        <WarningCircle size={13} aria-hidden="true"/>
                        <span>{err}</span>
                      </p>
                    )}
                    <div className="bot-orch-actions">
                      <Btn
                        primary
                        disabled={Boolean(busyId)}
                        onClick={() => void handleResolve(decision, 'approve')}
                      >
                        <Check size={13} aria-hidden="true"/>
                        <span>{busy ? '处理中…' : planId ? '核准计划' : '批准'}</span>
                      </Btn>
                      <Btn
                        quiet
                        disabled={Boolean(busyId)}
                        onClick={() => void handleResolve(decision, 'reject')}
                      >
                        <X size={13} aria-hidden="true"/>
                        <span>{planId ? '驳回' : '忽略'}</span>
                      </Btn>
                    </div>
                  </li>
                );
              })}

              {Object.entries(approvedPlans).map(([decisionId, plan]) => {
                const busy = busyId === decisionId;
                const err = itemError[decisionId];
                return (
                  <li key={`approved:${plan.id}`} className="bot-pending-modal-item">
                    <div className="bot-pending-modal-head">
                      <span className={`bot-orch-pill is-${plan.status === 'completed' ? 'ok' : 'info'}`}>
                        {plan.status === 'completed' ? '已执行完成' : '已核准待执行'}
                      </span>
                      <Link className="bot-orch-link" to="/bots" onClick={() => setOpen(false)}>
                        <span>在 Bots 查看</span>
                        <ArrowSquareOut size={12} aria-hidden="true"/>
                      </Link>
                    </div>
                    <strong className="bot-pending-modal-title">{plan.goal}</strong>
                    {err && (
                      <p className="bot-orch-inline-err" role="alert">
                        <WarningCircle size={13} aria-hidden="true"/>
                        <span>{err}</span>
                      </p>
                    )}
                    {plan.status === 'approved' && (
                      <div className="bot-orch-actions">
                        <Btn
                          primary
                          disabled={Boolean(busyId)}
                          onClick={() => void handleExecutePlan(decisionId, plan.id)}
                        >
                          <Play size={13} aria-hidden="true"/>
                          <span>{busy ? '执行中…' : '立即执行'}</span>
                        </Btn>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="modal-actions">
            <Link className="btn quiet" to="/bots" onClick={() => setOpen(false)}>
              打开 Bots 工作台
            </Link>
            <Btn onClick={() => setOpen(false)}>关闭</Btn>
          </div>
        </Modal>
      )}
    </>
  );
}
