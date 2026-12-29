import {useEffect, useRef, useState, type FormEvent} from 'react';
import {ArrowRight, CheckCircle, Play, Warning, X} from '@phosphor-icons/react';
import type {ProspectAutopilotResult, ProspectSource} from '../prospect-types';
import {
  createAutopilotOpId,
  runProspectingAutopilot,
} from './prospect-autopilot-client';
import {Btn, preventImeSubmit} from './ui';
import {readableError} from './ui-errors';

export interface AutopilotLaunchPreset {
  productName: string;
  region?: string;
  autoRun?: boolean;
  nonce: number;
}

const AUTOPILOT_SOURCES: readonly {id: ProspectSource; label: string}[] = [
  {id: 'public_web', label: '公开网页'},
  {id: 'agent_web', label: '互联网检索工作流'},
  {id: 'google_maps', label: '地图工作流'},
  {id: 'customs_public', label: '海关公开资料'},
];

export function ProspectAutopilotCard({
  botId,
  chatId,
  companyId,
  preset,
  onClose,
  onCompleted,
  onNavigate,
}: {
  botId: string;
  chatId: string | null;
  companyId: string;
  preset: AutopilotLaunchPreset | null;
  onClose: () => void;
  onCompleted?: (result: ProspectAutopilotResult) => void;
  onNavigate: (path: string) => void;
}) {
  const [productName, setProductName] = useState(preset?.productName ?? '');
  const [region, setRegion] = useState(preset?.region ?? '');
  const [customerProfile, setCustomerProfile] = useState('');
  const [sourceMode, setSourceMode] = useState<ProspectSource>('public_web');
  const [autoSend, setAutoSend] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ProspectAutopilotResult | null>(null);

  const mountedRef = useRef(true);
  const lastAutoNonceRef = useRef<number>(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function executeRun(params: {
    product: string;
    targetRegion: string;
    profile: string;
    source: ProspectSource;
    send: boolean;
  }) {
    const cleanProduct = params.product.trim();
    if (!cleanProduct) {
      setError('请先填写需要开发客户的产品名称');
      return;
    }
    setRunning(true);
    setError('');
    setResult(null);
    try {
      const output = await runProspectingAutopilot({
        opId: createAutopilotOpId(),
        botId,
        ...(chatId ? {chatId} : {}),
        productName: cleanProduct,
        ...(params.targetRegion.trim() ? {region: params.targetRegion.trim()} : {}),
        ...(params.profile.trim() ? {customerProfile: params.profile.trim()} : {}),
        sourceMode: params.source,
        currentCompanyId: companyId,
        autoSend: params.send,
      });
      if (!mountedRef.current) return;
      setResult(output);
      onCompleted?.(output);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(readableError(err instanceof Error ? err.message : '', '一键开发客户执行失败，请重试'));
    } finally {
      if (mountedRef.current) setRunning(false);
    }
  }

  useEffect(() => {
    if (!preset) return;
    if (preset.productName) setProductName(preset.productName);
    if (preset.region !== undefined) setRegion(preset.region);
    if (preset.autoRun && preset.productName.trim() && lastAutoNonceRef.current !== preset.nonce) {
      lastAutoNonceRef.current = preset.nonce;
      void executeRun({
        product: preset.productName,
        targetRegion: preset.region ?? '',
        profile: '',
        source: 'public_web',
        send: true,
      });
    }
  }, [preset]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (running) return;
    void executeRun({
      product: productName,
      targetRegion: region,
      profile: customerProfile,
      source: sourceMode,
      send: autoSend,
    });
  }

  return (
    <section className="gbot-autopilot-panel" aria-label="一键开发客户工作流">
      <div className="gbot-autopilot-head">
        <strong>一键开发客户</strong>
        <button
          type="button"
          className="gbot-ctx-remove"
          aria-label="收起一键开发客户面板"
          disabled={running}
          onClick={onClose}
        >
          <X size={12} aria-hidden="true"/>
        </button>
      </div>

      <form
        className="gbot-autopilot-form"
        onSubmit={handleSubmit}
        onKeyDown={preventImeSubmit}
        noValidate
      >
        <label className="gbot-autopilot-field">
          <span>自有产品名称 *</span>
          <input
            type="text"
            name="autopilotProduct"
            value={productName}
            disabled={running}
            onChange={e => setProductName(e.target.value)}
            placeholder="如：光伏组件、LED 投光灯…"
          />
        </label>

        <div className="gbot-autopilot-row">
          <label className="gbot-autopilot-field">
            <span>目标市场</span>
            <input
              type="text"
              name="autopilotRegion"
              value={region}
              disabled={running}
              onChange={e => setRegion(e.target.value)}
              placeholder="如：越南"
            />
          </label>
          <label className="gbot-autopilot-field">
            <span>找客来源</span>
            <select
              name="autopilotSource"
              value={sourceMode}
              disabled={running}
              onChange={e => setSourceMode(e.target.value as ProspectSource)}
            >
              {AUTOPILOT_SOURCES.map(item => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="gbot-autopilot-field">
          <span>目标客户画像（选填）</span>
          <input
            type="text"
            name="autopilotProfile"
            value={customerProfile}
            disabled={running}
            onChange={e => setCustomerProfile(e.target.value)}
            placeholder="如：当地工程进口商、分销商"
          />
        </label>

        <label className="gbot-autopilot-check">
          <input
            type="checkbox"
            checked={autoSend}
            disabled={running}
            onChange={e => setAutoSend(e.target.checked)}
          />
          <span>拟定草稿后经绑定邮箱发送（严格过 8 项硬门禁）</span>
        </label>

        {error && (
          <div className="gbot-alert" role="alert">
            <span>{error}</span>
          </div>
        )}

        <div className="gbot-autopilot-actions">
          <Btn type="submit" primary className="prospecting-sm-btn" disabled={running}>
            <Play size={12} weight="fill" aria-hidden="true"/>
            {running ? '正在串联执行 1→4 步…' : '立即启动'}
          </Btn>
        </div>
      </form>

      {result && (
        <div
          className={`gbot-autopilot-result is-${result.status}`}
          role="status"
          data-autopilot-status={result.status}
        >
          <div className="gbot-autopilot-result-head">
            {result.status === 'completed' ? (
              <CheckCircle size={14} weight="fill" aria-hidden="true"/>
            ) : (
              <Warning size={14} weight="fill" aria-hidden="true"/>
            )}
            <strong>
              {result.status === 'completed'
                ? '全流程已完成'
                : result.status === 'partial'
                  ? '部分完成，请查看明细'
                  : '草稿已落库，发信待处理'}
            </strong>
          </div>

          <ul className="gbot-autopilot-steps bot-tabular">
            <li>1 调研：候选 HS {result.stages.research.hsCandidateCount} 项</li>
            <li>
              2 找客：抓取 {result.stages.find.rawHitCount} 条 / 新增{' '}
              {result.stages.find.newCompanyCount} 家
            </li>
            <li>
              3 筛选：选中 {result.stages.screen.selectedLeadIds.length} 家（跳过禁联{' '}
              {result.stages.screen.skippedDncCount}、无邮箱{' '}
              {result.stages.screen.skippedNoEmailCount}）
            </li>
            <li>
              4 拟信：新建 {result.stages.draft.createdCount} 封 / 复用{' '}
              {result.stages.draft.reusedExistingCount} 封
            </li>
            <li>
              5 发送：
              {result.stages.send.blockedReason
                ? result.stages.send.blockedReason
                : result.stages.send.status === 'skipped'
                  ? '已跳过'
                  : `已发 ${result.stages.send.sentCount} 封，失败/拦截 ${result.stages.send.failedCount} 封`}
            </li>
          </ul>

          <div className="gbot-autopilot-links">
            <Btn
              primary
              className="prospecting-sm-btn"
              onClick={() => onNavigate(result.analyticsUrl)}
            >
              前往触达分析
              <ArrowRight size={12} aria-hidden="true"/>
            </Btn>
            <Btn
              quiet
              className="prospecting-sm-btn"
              onClick={() => onNavigate(result.outreachUrl)}
            >
              查看开发信
            </Btn>
          </div>
        </div>
      )}
    </section>
  );
}
