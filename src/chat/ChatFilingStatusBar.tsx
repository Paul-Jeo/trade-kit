import {useState} from 'react';
import {createPortal} from 'react-dom';
import {
  CheckCircle,
  CircleNotch,
  UserPlus,
  WarningCircle,
} from '@phosphor-icons/react';
import {Btn, Modal} from '../shared/ui';
import type {ChatFilingViewModel} from './chat-filing-state';

const FIELD_LABELS: Record<string, string> = {
  owner: '负责人',
  cityPort: '城市与港口',
  needs: '意向需求',
  cycle: '采购周期',
  nextAction: '下一步行动',
  nextFollowup: '下次跟进日期',
  latestSummary: '最新沟通摘要',
  tier: '客户档位',
  name: '客户名称',
  stage: '商机阶段',
};

function readableFieldName(key: string): string {
  if (key.startsWith('tag:')) return '客户标签';
  return FIELD_LABELS[key] ?? key;
}

export function ChatFilingStatusBar({
  viewModel,
  disabled = false,
  onOneClickFile,
  onLinkExisting,
  onResolveConflict,
  onViewEvidence,
  onReanalyze,
  onEdit,
}: {
  viewModel: ChatFilingViewModel;
  disabled?: boolean;
  onOneClickFile?: () => void;
  onLinkExisting?: () => void;
  onResolveConflict?: () => void;
  onViewEvidence?: () => boolean;
  onReanalyze?: () => void;
  onEdit?: () => void;
}) {
  const [evidenceModalOpen, setEvidenceModalOpen] = useState(false);

  if (!viewModel.visible) return null;

  function handleViewEvidenceClick() {
    if (onViewEvidence && onViewEvidence()) return;
    setEvidenceModalOpen(true);
  }

  return (
    <>
      <div
        className={`chat-filing-bar is-${viewModel.state}`}
        role="status"
        aria-live="polite"
        title={viewModel.detail || viewModel.label}
      >
        <div className="chat-filing-main">
          <span className="chat-filing-icon" aria-hidden>
            {viewModel.state === 'processing' ? (
              <CircleNotch size={14} className="chat-filing-spin"/>
            ) : viewModel.state === 'filed' ? (
              <CheckCircle size={14}/>
            ) : viewModel.state === 'conflict' ? (
              <WarningCircle size={14}/>
            ) : (
              <UserPlus size={14}/>
            )}
          </span>
          <span className="chat-filing-label">{viewModel.label}</span>
        </div>

        <div className="chat-filing-actions">
          {viewModel.actions.canOneClickFile && onOneClickFile && (
            <button
              type="button"
              className="chat-filing-act is-primary"
              disabled={disabled}
              onClick={onOneClickFile}
            >
              一键建档
            </button>
          )}
          {viewModel.actions.canLinkExisting && onLinkExisting && (
            <button
              type="button"
              className="chat-filing-act"
              disabled={disabled}
              onClick={onLinkExisting}
            >
              关联已有客户
            </button>
          )}
          {viewModel.actions.canResolveConflict && onResolveConflict && (
            <button
              type="button"
              className="chat-filing-act is-warn"
              disabled={disabled}
              onClick={onResolveConflict}
            >
              核对并关联
            </button>
          )}
          {viewModel.actions.canViewEvidence && (
            <button
              type="button"
              className="chat-filing-act"
              disabled={disabled}
              onClick={handleViewEvidenceClick}
            >
              查看依据
            </button>
          )}
          {viewModel.actions.canReanalyze && onReanalyze && (
            <button
              type="button"
              className="chat-filing-act"
              disabled={disabled}
              onClick={onReanalyze}
            >
              重新分析
            </button>
          )}
          {viewModel.actions.canEdit && onEdit && (
            <button
              type="button"
              className="chat-filing-act"
              disabled={disabled}
              onClick={onEdit}
            >
              修改
            </button>
          )}
        </div>
      </div>

      {viewModel.errorMessage && (
        <div className="chat-filing-error" role="alert">
          {viewModel.errorMessage}
        </div>
      )}

      {evidenceModalOpen && createPortal(
        <Modal
          title="建档依据"
          subtitle={viewModel.detail || viewModel.label}
          onClose={() => setEvidenceModalOpen(false)}
          className="chat-crm-modal"
        >
          <div className="chat-crm-modal-form">
            {viewModel.updatedFields.length > 0 && (
              <p className="chat-filing-evidence-meta">
                本次补充：{viewModel.updatedFields.map(readableFieldName).join('、')}
              </p>
            )}
            {viewModel.protectedFields.length > 0 && (
              <p className="chat-filing-evidence-meta">
                已保留人工记录：{viewModel.protectedFields.map(readableFieldName).join('、')}
              </p>
            )}
            {viewModel.evidenceExcerpts.length > 0 ? (
              <ul className="chat-filing-evidence-list">
                {viewModel.evidenceExcerpts.map((item, idx) => (
                  <li key={`${item.location}:${idx}`} className="chat-filing-evidence-item">
                    <span className="chat-filing-evidence-loc">{item.location}</span>
                    <p className="chat-filing-evidence-quote">{item.quote}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="chat-rp-empty-line">当前会话暂无可展示的原文摘录，可点击「重新分析」提取最新要点。</p>
            )}
            <div className="modal-actions">
              <Btn onClick={() => setEvidenceModalOpen(false)}>关闭</Btn>
            </div>
          </div>
        </Modal>,
        document.body,
      )}
    </>
  );
}
