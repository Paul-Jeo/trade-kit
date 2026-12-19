import {useEffect, useMemo, useRef, useState, type DragEvent} from 'react';
import {
  ArrowLeft,
  CheckSquare,
  FilePlus,
  FolderOpen,
  Prohibit,
  Warning,
  WarningCircle,
} from '@phosphor-icons/react';
import type {
  KbAssetDiffOp,
  KbAssetPolicy,
  KbConflictWarning,
  KbEntryDiffOp,
  KbImportRun,
  KbQuoteDiffOp,
  KbWorkspaceResponse,
} from '../kb-types';
import {Btn, Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {applyKbImport, discardKbImport, previewKbImport} from './kb-client';
import {
  buildImportPayloads,
  extractFilesFromDataTransfer,
  formatFileSize,
  scanFileList,
  type ScannedFileCandidate,
  type ScannedFileKind,
} from './kb-folder-scanner';

type KbFolderImportModalProps = {
  companyId: string;
  companyName: string;
  onClose: () => void;
  onApplied: (workspace: KbWorkspaceResponse, summaryText: string) => void;
};

type ScanFilter = 'active' | 'all' | 'forbidden';

const KIND_LABELS: Record<ScannedFileKind, string> = {
  table: '报价表',
  document: '文档',
  asset: '素材',
  skipped: '默认跳过',
};

const POLICY_LABELS: Record<KbAssetPolicy, string> = {
  allow: '允许外发',
  restricted: '限区谨慎',
  forbidden: '禁用外发',
};

const CONFLICT_KIND_LABELS: Record<KbConflictWarning['kind'], string> = {
  rule_conflict: '规则冲突',
  price_change: '价格变动',
  forbidden_asset: '禁发文件',
  parse_warning: '解析提醒',
};

function allDiffOpIds(run: KbImportRun): string[] {
  return [
    ...run.proposedDiff.entries.map(op => op.opId),
    ...run.proposedDiff.quotes.map(op => op.opId),
    ...run.proposedDiff.assets.map(op => op.opId),
  ];
}

function safeDefaultOpIds(run: KbImportRun): Set<string> {
  const riskyOpIds = new Set<string>();
  for (const item of run.conflicts) {
    if (item.severity === 'high' && item.kind !== 'forbidden_asset' && item.relatedOpId) {
      riskyOpIds.add(item.relatedOpId);
    }
  }
  const selected = new Set<string>();
  for (const op of run.proposedDiff.entries) {
    if (op.action !== 'deprecate' && !riskyOpIds.has(op.opId)) selected.add(op.opId);
  }
  for (const op of run.proposedDiff.quotes) {
    if (!riskyOpIds.has(op.opId)) selected.add(op.opId);
  }
  for (const op of run.proposedDiff.assets) {
    if (!riskyOpIds.has(op.opId)) selected.add(op.opId);
  }
  return selected;
}

function hasConfigPatch(run: KbImportRun): boolean {
  const pricingKeys = Object.keys(run.proposedDiff.pricingConfigPatch ?? {});
  const guardKeys = Object.keys(run.proposedDiff.guardConfigPatch ?? {});
  return pricingKeys.length > 0 || guardKeys.length > 0;
}

export function KbFolderImportModal({companyId, companyName, onClose, onApplied}: KbFolderImportModalProps) {
  const folderInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<'scan' | 'review'>('scan');
  const [candidates, setCandidates] = useState<ScannedFileCandidate[]>([]);
  const [scanFilter, setScanFilter] = useState<ScanFilter>('active');
  const [useAiDistill, setUseAiDistill] = useState(true);
  const [dragOver, setDragOver] = useState(false);

  const [busyText, setBusyText] = useState('');
  const [error, setError] = useState('');

  const [previewRun, setPreviewRun] = useState<KbImportRun | null>(null);
  const [downgradedFiles, setDowngradedFiles] = useState<string[]>([]);
  const [acceptedOps, setAcceptedOps] = useState<Set<string>>(() => new Set());
  const [applyConfigPatches, setApplyConfigPatches] = useState(true);

  useEffect(() => {
    const input = folderInputRef.current;
    if (!input) return;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
  }, [step]);

  const stats = useMemo(() => {
    let tables = 0;
    let docs = 0;
    let assets = 0;
    let skipped = 0;
    let forbidden = 0;
    let selected = 0;
    for (const item of candidates) {
      if (item.kind === 'table') tables++;
      else if (item.kind === 'document') docs++;
      else if (item.kind === 'asset') assets++;
      else skipped++;
      if (item.forbidden && item.kind !== 'skipped') forbidden++;
      if (item.selected && item.kind !== 'skipped') selected++;
    }
    return {total: candidates.length, tables, docs, assets, skipped, forbidden, selected};
  }, [candidates]);

  const visibleCandidates = useMemo(() => {
    if (scanFilter === 'all') return candidates;
    if (scanFilter === 'forbidden') return candidates.filter(c => c.forbidden);
    return candidates.filter(c => c.kind !== 'skipped');
  }, [candidates, scanFilter]);

  const mergeScanned = (incoming: ScannedFileCandidate[]) => {
    setError('');
    setCandidates(prev => {
      if (!prev.length) return incoming;
      const merged = new Map(prev.map(item => [item.id, item]));
      for (const item of incoming) merged.set(item.id, item);
      return scanFileList([...merged.values()].map(item => ({file: item.file, relativePath: item.relativePath})));
    });
  };

  const handleFileList = (list: FileList | null) => {
    if (!list || !list.length) return;
    const scanned = scanFileList(Array.from(list));
    mergeScanned(scanned);
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (busyText) return;
    try {
      const extracted = await extractFilesFromDataTransfer(event.dataTransfer);
      if (!extracted.length) {
        setError('没有识别到可导入的文件，请重新拖入文件夹或文件。');
        return;
      }
      mergeScanned(scanFileList(extracted));
    } catch {
      setError('读取拖入的文件夹未成功，请点击“选择本地文件夹”重试。');
    }
  };

  const toggleCandidate = (id: string) => {
    setCandidates(prev =>
      prev.map(item => (item.id === id && item.kind !== 'skipped' ? {...item, selected: !item.selected} : item)),
    );
  };

  const selectAllValid = (checked: boolean) => {
    setCandidates(prev =>
      prev.map(item => (item.kind === 'skipped' ? item : {...item, selected: checked})),
    );
  };

  const handlePreview = async () => {
    if (!stats.selected) {
      setError('请至少勾选一个有效文件再解析预览。');
      return;
    }
    setError('');
    setDowngradedFiles([]);
    setBusyText(`正在读取并校验文件 (0 / ${stats.selected})…`);
    try {
      const downgraded: string[] = [];
      const payloads = await buildImportPayloads(
        candidates,
        (done, total) => {
          setBusyText(`正在读取并校验文件 (${done} / ${total})…`);
        },
        {onBatchDowngrade: paths => downgraded.push(...paths)},
      );
      setDowngradedFiles(downgraded);
      setBusyText(useAiDistill ? '正在解析表头并检查规则冲突…' : '正在生成变更预览…');
      const {run} = await previewKbImport({
        companyId,
        files: payloads,
        useAiDistill,
      });
      setPreviewRun(run);
      setAcceptedOps(safeDefaultOpIds(run));
      setApplyConfigPatches(hasConfigPatch(run) && !run.conflicts.some(c => c.severity === 'high'));
      setStep('review');
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '解析预览未成功，已保留文件清单，请重试。'));
    } finally {
      setBusyText('');
    }
  };

  const handleApply = async () => {
    if (!previewRun) return;
    const opIds = [...acceptedOps];
    const applyConfig = hasConfigPatch(previewRun) && applyConfigPatches;
    if (!opIds.length && !applyConfig) {
      setError('请至少勾选一项要写入的变更。');
      return;
    }
    setError('');
    setBusyText('正在写入知识库…');
    try {
      const result = await applyKbImport(previewRun.id, {
        acceptedOpIds: opIds,
        applyConfigPatches: applyConfig,
      });
      onApplied(result.workspace, `已写入 ${opIds.length} 项变更到“${companyName}”知识库`);
      onClose();
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '写入知识库未成功，勾选记录已保留，请重试。'));
    } finally {
      setBusyText('');
    }
  };

  const handleDiscardAndClose = async () => {
    if (busyText) return;
    if (previewRun && previewRun.status === 'draft') {
      setBusyText('正在放弃本次预览…');
      try {
        await discardKbImport(previewRun.id);
      } catch {
        // Closing draft preview should not trap the user if discard call fails.
      } finally {
        setBusyText('');
      }
    }
    onClose();
  };

  const toggleOp = (opId: string) => {
    setAcceptedOps(prev => {
      const next = new Set(prev);
      if (next.has(opId)) next.delete(opId);
      else next.add(opId);
      return next;
    });
  };

  const totalOps = previewRun ? allDiffOpIds(previewRun).length : 0;
  const configPatchAvailable = previewRun ? hasConfigPatch(previewRun) : false;
  const hasAnyDiff = totalOps > 0 || configPatchAvailable;
  const conflictSeverityByOpId = useMemo(() => {
    const map = new Map<string, 'warning' | 'high'>();
    if (!previewRun) return map;
    for (const item of previewRun.conflicts) {
      if (!item.relatedOpId) continue;
      if (item.severity === 'high' || !map.has(item.relatedOpId)) {
        map.set(item.relatedOpId, item.severity);
      }
    }
    return map;
  }, [previewRun]);

  return (
    <Modal
      title={step === 'scan' ? '导入本地文件夹' : '核对变更并写入知识库'}
      subtitle={`当前公司：${companyName}`}
      onClose={() => void handleDiscardAndClose()}
      closeDisabled={Boolean(busyText)}
      wide
      className="kb-import-modal"
    >
      <div className="kb-import-steps" aria-label="导入步骤">
        <span className={`kb-step-pill${step === 'scan' ? ' is-active' : ' is-done'}`}>1 选择文件夹与预筛</span>
        <span className="kb-step-sep" aria-hidden="true">/</span>
        <span className={`kb-step-pill${step === 'review' ? ' is-active' : ''}`}>2 审核差异与冲突确认</span>
      </div>

      {error && (
        <div className="kb-inline-error" role="alert">
          <WarningCircle size={16} weight="fill" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {step === 'scan' ? (
        <div className="kb-import-body">
          <input
            ref={folderInputRef}
            type="file"
            multiple
            className="visually-hidden"
            tabIndex={-1}
            aria-label="选择本地文件夹"
            onChange={e => {
              handleFileList(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="visually-hidden"
            tabIndex={-1}
            aria-label="选择单个或多个文件"
            onChange={e => {
              handleFileList(e.target.files);
              e.target.value = '';
            }}
          />

          <div
            className={`kb-dropzone${dragOver ? ' is-dragover' : ''}`}
            onDragOver={e => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={e => void handleDrop(e)}
          >
            <FolderOpen size={26} aria-hidden="true" className="kb-dropzone-icon" />
            <div className="kb-dropzone-text">
              <strong>拖入整个资料文件夹，或点击下方按钮选择</strong>
              <span>自动跳过开发目录、压缩包与历史归档；超过 10 MB 的图片和视频仅登记路径与防误发状态。</span>
            </div>
            <div className="kb-dropzone-actions">
              <Btn primary={candidates.length === 0} disabled={Boolean(busyText)} onClick={() => folderInputRef.current?.click()}>
                <FolderOpen size={15} aria-hidden="true" />
                选择本地文件夹
              </Btn>
              <Btn disabled={Boolean(busyText)} onClick={() => fileInputRef.current?.click()}>
                <FilePlus size={15} aria-hidden="true" />
                选择单个文件
              </Btn>
            </div>
          </div>

          {candidates.length > 0 && (
            <div className="kb-scan-section">
              <div className="kb-scan-summary">
                <div className="kb-scan-metrics">
                  <span>
                    已选 <strong className="kb-num">{stats.selected}</strong> / {stats.total} 个文件
                  </span>
                  <span className="kb-muted-dot" aria-hidden="true">·</span>
                  <span>
                    报价表 <b className="kb-num">{stats.tables}</b> · 文档 <b className="kb-num">{stats.docs}</b> · 素材{' '}
                    <b className="kb-num">{stats.assets}</b> · 默认跳过 <b className="kb-num">{stats.skipped}</b>
                  </span>
                  {stats.forbidden > 0 && (
                    <span className="kb-pill is-danger">
                      <Prohibit size={12} aria-hidden="true" />
                      含 {stats.forbidden} 个禁发 / 内部留档路径
                    </span>
                  )}
                </div>
                <div className="kb-scan-controls">
                  <div className="kb-seg" role="tablist" aria-label="筛选扫描清单">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={scanFilter === 'active'}
                      className={scanFilter === 'active' ? 'is-active' : ''}
                      onClick={() => setScanFilter('active')}
                    >
                      待导入 ({stats.total - stats.skipped})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={scanFilter === 'all'}
                      className={scanFilter === 'all' ? 'is-active' : ''}
                      onClick={() => setScanFilter('all')}
                    >
                      全部 ({stats.total})
                    </button>
                    {stats.forbidden > 0 && (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={scanFilter === 'forbidden'}
                        className={scanFilter === 'forbidden' ? 'is-active' : ''}
                        onClick={() => setScanFilter('forbidden')}
                      >
                        禁发标记 ({stats.forbidden})
                      </button>
                    )}
                  </div>
                  <div className="row-actions">
                    <Btn quiet disabled={Boolean(busyText)} onClick={() => selectAllValid(true)}>
                      全选有效
                    </Btn>
                    <Btn quiet disabled={Boolean(busyText)} onClick={() => selectAllValid(false)}>
                      全不选
                    </Btn>
                    <Btn
                      quiet
                      disabled={Boolean(busyText)}
                      onClick={() => {
                        setCandidates([]);
                        setError('');
                      }}
                    >
                      清空
                    </Btn>
                  </div>
                </div>
              </div>

              <div className="kb-scan-table-wrap">
                <table className="kb-table kb-scan-table">
                  <thead>
                    <tr>
                      <th scope="col" className="kb-col-check">
                        <span className="visually-hidden">选择</span>
                      </th>
                      <th scope="col">相对路径</th>
                      <th scope="col">识别类型</th>
                      <th scope="col" className="kb-col-num">
                        体积
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleCandidates.map(item => (
                      <tr
                        key={item.id}
                        className={`${item.kind === 'skipped' ? 'is-muted-row' : ''}${item.forbidden ? ' is-forbidden-row' : ''}`}
                      >
                        <td className="kb-col-check">
                          <input
                            type="checkbox"
                            checked={item.selected}
                            disabled={item.kind === 'skipped' || Boolean(busyText)}
                            aria-label={`选择 ${item.relativePath}`}
                            onChange={() => toggleCandidate(item.id)}
                          />
                        </td>
                        <td>
                          <div className="kb-path-cell">
                            <span className="kb-path-mono" title={item.relativePath}>
                              {item.relativePath}
                            </span>
                            {item.forbidden && (
                              <span className="kb-pill is-danger" title={item.forbiddenReason}>
                                禁用 / 内部留档
                              </span>
                            )}
                            {item.oversized && (
                              <span className="kb-pill is-warn" title={item.truncatedWarning}>
                                仅登记信息
                              </span>
                            )}
                          </div>
                          {(item.skipReason || item.truncatedWarning || item.forbiddenReason) && (
                            <small className="kb-row-subnote">
                              {item.skipReason ?? item.forbiddenReason ?? item.truncatedWarning}
                            </small>
                          )}
                        </td>
                        <td>
                          <span
                            className={`kb-pill ${
                              item.kind === 'table'
                                ? 'is-info'
                                : item.kind === 'document'
                                  ? 'is-neutral'
                                  : item.kind === 'asset'
                                    ? item.forbidden
                                      ? 'is-danger'
                                      : 'is-ok'
                                    : 'is-muted'
                            }`}
                          >
                            {KIND_LABELS[item.kind]}
                          </span>
                        </td>
                        <td className="kb-col-num">{formatFileSize(item.sizeBytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <label className="kb-check-row">
                <input
                  type="checkbox"
                  checked={useAiDistill}
                  disabled={Boolean(busyText)}
                  onChange={e => setUseAiDistill(e.target.checked)}
                />
                <span>使用智能提纯表头与冲突检查（自动识别报价列名并比对现有规则冲突）</span>
              </label>
            </div>
          )}

          <div className="modal-actions kb-modal-footer">
            <span className="kb-modal-status" role="status">
              {busyText}
            </span>
            <div className="row-actions">
              <Btn onClick={() => void handleDiscardAndClose()} disabled={Boolean(busyText)}>
                取消
              </Btn>
              <Btn primary disabled={Boolean(busyText) || stats.selected === 0} onClick={() => void handlePreview()}>
                {busyText ? '正在解析…' : `解析预览（${stats.selected} 个文件）`}
              </Btn>
            </div>
          </div>
        </div>
      ) : previewRun ? (
        <div className="kb-import-body">
          <div className="kb-review-meta">
            <span>
              文件扫描：<b className="kb-num">{previewRun.sourceFiles.filter(f => f.status === 'parsed').length}</b> 解析成功 ·{' '}
              <b className="kb-num">{previewRun.sourceFiles.filter(f => f.status === 'unchanged').length}</b> 无变化 ·{' '}
              <b className="kb-num">{previewRun.sourceFiles.filter(f => f.status === 'failed').length}</b> 未能读取
            </span>
            <div className="row-actions">
              <Btn
                quiet
                disabled={Boolean(busyText) || totalOps === 0}
                onClick={() => setAcceptedOps(new Set(allDiffOpIds(previewRun)))}
              >
                全选
              </Btn>
              <Btn
                quiet
                disabled={Boolean(busyText) || totalOps === 0}
                onClick={() => setAcceptedOps(safeDefaultOpIds(previewRun))}
              >
                仅选安全项
              </Btn>
              <Btn quiet disabled={Boolean(busyText) || totalOps === 0} onClick={() => setAcceptedOps(new Set())}>
                全不选
              </Btn>
            </div>
          </div>

          {downgradedFiles.length > 0 && (
            <div className="kb-notice is-warn" role="status">
              <Warning size={15} weight="fill" aria-hidden="true" />
              <span>
                本次目录总文件体积较大，已自动将 {downgradedFiles.length} 个较大文件改为仅登记路径（防单次超限）；如需解析正文，请单独分批导入。
              </span>
            </div>
          )}

          {previewRun.conflicts.length > 0 && (
            <section className="kb-conflict-box" aria-label="冲突与风险提醒">
              <div className="kb-conflict-head">
                <Warning size={16} weight="fill" aria-hidden="true" />
                <strong>发现 {previewRun.conflicts.length} 条冲突或变动提醒（高风险项默认未勾选）</strong>
              </div>
              <ul className="kb-conflict-list">
                {previewRun.conflicts.map(conflict => (
                  <li key={conflict.id} className={conflict.severity === 'high' ? 'is-high' : 'is-warn'}>
                    <span className={`kb-pill ${conflict.severity === 'high' ? 'is-danger' : 'is-warn'}`}>
                      {CONFLICT_KIND_LABELS[conflict.kind]}
                    </span>
                    <div className="kb-conflict-text">
                      <p>{conflict.message}</p>
                      {conflict.sourceRef && <small>{conflict.sourceRef}</small>}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {!hasAnyDiff ? (
            <div className="kb-empty-inline">
              <CheckSquare size={24} aria-hidden="true" />
              <p>所选文件与当前知识库内容一致，没有需要写入的新变更。</p>
            </div>
          ) : (
            <div className="kb-diff-scroll">
              {configPatchAvailable && (
                <section className="kb-diff-group">
                  <div className="kb-diff-group-head">
                    <h3>公式与防撞单设置更新</h3>
                  </div>
                  <label className="kb-diff-item">
                    <input
                      type="checkbox"
                      checked={applyConfigPatches}
                      disabled={Boolean(busyText)}
                      onChange={e => setApplyConfigPatches(e.target.checked)}
                    />
                    <div className="kb-diff-main">
                      <strong>同步更新公司报价公式或防撞单参数</strong>
                      <small className="kb-row-subnote">
                        {[
                          previewRun.proposedDiff.pricingConfigPatch?.fxRate !== undefined
                            ? `汇率 ${previewRun.proposedDiff.pricingConfigPatch.fxRate}`
                            : '',
                          previewRun.proposedDiff.pricingConfigPatch?.defaultMarkupRate !== undefined
                            ? `默认加成 ${(previewRun.proposedDiff.pricingConfigPatch.defaultMarkupRate * 100).toFixed(1)}%`
                            : '',
                          previewRun.proposedDiff.guardConfigPatch?.colleagueWindowHours !== undefined
                            ? `防撞单 ${previewRun.proposedDiff.guardConfigPatch.colleagueWindowHours} 小时`
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · ') || '包含配置项更新'}
                      </small>
                    </div>
                  </label>
                </section>
              )}

              {previewRun.proposedDiff.entries.length > 0 && (
                <section className="kb-diff-group">
                  <div className="kb-diff-group-head">
                    <h3>规则与市场问答（{previewRun.proposedDiff.entries.length}）</h3>
                  </div>
                  {previewRun.proposedDiff.entries.map(op => (
                    <EntryDiffRow
                      key={op.opId}
                      op={op}
                      checked={acceptedOps.has(op.opId)}
                      conflictSeverity={conflictSeverityByOpId.get(op.opId)}
                      disabled={Boolean(busyText)}
                      onToggle={() => toggleOp(op.opId)}
                    />
                  ))}
                </section>
              )}

              {previewRun.proposedDiff.quotes.length > 0 && (
                <section className="kb-diff-group">
                  <div className="kb-diff-group-head">
                    <h3>产品与报价表（{previewRun.proposedDiff.quotes.length}）</h3>
                  </div>
                  {previewRun.proposedDiff.quotes.map(op => (
                    <QuoteDiffRow
                      key={op.opId}
                      op={op}
                      checked={acceptedOps.has(op.opId)}
                      conflictSeverity={conflictSeverityByOpId.get(op.opId)}
                      disabled={Boolean(busyText)}
                      onToggle={() => toggleOp(op.opId)}
                    />
                  ))}
                </section>
              )}

              {previewRun.proposedDiff.assets.length > 0 && (
                <section className="kb-diff-group">
                  <div className="kb-diff-group-head">
                    <h3>素材与防误发登记（{previewRun.proposedDiff.assets.length}）</h3>
                  </div>
                  {previewRun.proposedDiff.assets.map(op => (
                    <AssetDiffRow
                      key={op.opId}
                      op={op}
                      checked={acceptedOps.has(op.opId)}
                      conflictSeverity={conflictSeverityByOpId.get(op.opId)}
                      disabled={Boolean(busyText)}
                      onToggle={() => toggleOp(op.opId)}
                    />
                  ))}
                </section>
              )}
            </div>
          )}

          <div className="modal-actions kb-modal-footer">
            <div className="row-actions">
              <Btn
                quiet
                disabled={Boolean(busyText)}
                onClick={() => {
                  setStep('scan');
                  setError('');
                }}
              >
                <ArrowLeft size={14} aria-hidden="true" />
                返回重选
              </Btn>
              <span className="kb-modal-status" role="status">
                {busyText || `已勾选 ${acceptedOps.size} / ${totalOps} 项变更`}
              </span>
            </div>
            <div className="row-actions">
              <Btn onClick={() => void handleDiscardAndClose()} disabled={Boolean(busyText)}>
                放弃预览
              </Btn>
              <Btn
                primary
                disabled={Boolean(busyText) || (!acceptedOps.size && !(configPatchAvailable && applyConfigPatches))}
                onClick={() => void handleApply()}
              >
                {busyText ? '正在写入…' : '确认写入知识库'}
              </Btn>
            </div>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

function EntryDiffRow({
  op,
  checked,
  conflictSeverity,
  disabled,
  onToggle,
}: {
  op: KbEntryDiffOp;
  checked: boolean;
  conflictSeverity?: 'warning' | 'high';
  disabled: boolean;
  onToggle: () => void;
}) {
  const actionLabel = op.action === 'add' ? '新增' : op.action === 'update' ? '更新' : '建议废弃';
  const actionClass = op.action === 'add' ? 'is-ok' : op.action === 'update' ? 'is-info' : 'is-warn';

  return (
    <label className={`kb-diff-item${conflictSeverity === 'high' ? ' is-conflict-high' : conflictSeverity === 'warning' ? ' is-conflict-warn' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={onToggle} />
      <div className="kb-diff-main">
        <div className="kb-diff-title-row">
          <span className={`kb-pill ${actionClass}`}>{actionLabel}</span>
          <span className="kb-pill is-neutral">{op.kind === 'rule' ? '业务红线' : '市场问答'}</span>
          {conflictSeverity && (
            <span className={`kb-pill ${conflictSeverity === 'high' ? 'is-danger' : 'is-warn'}`}>
              {conflictSeverity === 'high' ? '存在高风险冲突' : '变动提醒'}
            </span>
          )}
          <strong>{op.title}</strong>
          {'topic' in op && <span className="kb-diff-topic">{op.topic}</span>}
        </div>
        {op.action === 'update' ? (
          <div className="kb-diff-compare">
            <p className="kb-diff-before">原内容：{op.previousContent}</p>
            <p className="kb-diff-after">新内容：{op.content}</p>
          </div>
        ) : op.action === 'deprecate' ? (
          <p className="kb-diff-body">建议原因：{op.reason}</p>
        ) : (
          <p className="kb-diff-body">{op.content}</p>
        )}
        {op.sourceRef && <small className="kb-row-subnote">来源：{op.sourceRef}</small>}
      </div>
    </label>
  );
}

function QuoteDiffRow({
  op,
  checked,
  conflictSeverity,
  disabled,
  onToggle,
}: {
  op: KbQuoteDiffOp;
  checked: boolean;
  conflictSeverity?: 'warning' | 'high';
  disabled: boolean;
  onToggle: () => void;
}) {
  const isUpdate = Boolean(op.existingRowId);
  const priceChanged =
    op.previousCostPrice !== undefined && op.previousCostPrice !== null && op.previousCostPrice !== op.costPrice;

  return (
    <label className={`kb-diff-item${conflictSeverity === 'high' ? ' is-conflict-high' : conflictSeverity === 'warning' ? ' is-conflict-warn' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={onToggle} />
      <div className="kb-diff-main">
        <div className="kb-diff-title-row">
          <span className={`kb-pill ${isUpdate ? 'is-info' : 'is-ok'}`}>{isUpdate ? '更新报价' : '新增报价'}</span>
          {conflictSeverity && (
            <span className={`kb-pill ${conflictSeverity === 'high' ? 'is-danger' : 'is-warn'}`}>
              {conflictSeverity === 'high' ? '高风险变动' : '价格变动'}
            </span>
          )}
          <strong>
            {op.brand} · {op.model}
          </strong>
          {op.spec && <span className="kb-diff-topic">{op.spec}</span>}
          <span className="kb-diff-price kb-num">
            {priceChanged && (
              <span className="kb-price-old">
                {op.costCurrency} {op.previousCostPrice} →
              </span>
            )}
            <span>
              {op.costPrice !== null ? `${op.costCurrency} ${op.costPrice} / ${op.unit || '件'}` : '成本待补充'}
            </span>
          </span>
        </div>
        {(op.restrictions || op.sourceRef) && (
          <small className="kb-row-subnote">
            {[op.restrictions ? `限制：${op.restrictions}` : '', op.sourceRef ? `来源：${op.sourceRef}` : '']
              .filter(Boolean)
              .join(' · ')}
          </small>
        )}
      </div>
    </label>
  );
}

function AssetDiffRow({
  op,
  checked,
  conflictSeverity,
  disabled,
  onToggle,
}: {
  op: KbAssetDiffOp;
  checked: boolean;
  conflictSeverity?: 'warning' | 'high';
  disabled: boolean;
  onToggle: () => void;
}) {
  const policyClass =
    op.sendPolicy === 'allow' ? 'is-ok' : op.sendPolicy === 'restricted' ? 'is-warn' : 'is-danger';

  return (
    <label className={`kb-diff-item${conflictSeverity === 'high' ? ' is-conflict-high' : conflictSeverity === 'warning' ? ' is-conflict-warn' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={onToggle} />
      <div className="kb-diff-main">
        <div className="kb-diff-title-row">
          <span className={`kb-pill ${policyClass}`}>{POLICY_LABELS[op.sendPolicy]}</span>
          {conflictSeverity && (
            <span className={`kb-pill ${conflictSeverity === 'high' ? 'is-danger' : 'is-warn'}`}>
              需人工复核
            </span>
          )}
          <strong>{op.filename}</strong>
          <span className="kb-path-mono">{op.relativePath}</span>
        </div>
        {(op.useCase || op.cautionNote) && (
          <small className="kb-row-subnote">
            {[op.useCase, op.cautionNote].filter(Boolean).join(' · ')}
          </small>
        )}
      </div>
    </label>
  );
}
