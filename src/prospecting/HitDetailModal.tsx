import {ArrowCounterClockwise, ArrowSquareOut, MapPin} from '@phosphor-icons/react';
import type {ProspectHit} from '../prospect-types';
import {Btn, Modal} from '../shared/ui';
import {
  bucketMetaById,
  canRestoreExcludedHit,
  canUndoRestoredHit,
  formatReadableExcerpt,
} from './prospecting-state';

export function HitDetailModal({
  hit,
  reason,
  busy = false,
  onClose,
  onRestore,
  onUndo,
  onJumpToDossier,
  onOpenMapsReview,
}: {
  hit: ProspectHit;
  reason: string;
  busy?: boolean;
  onClose: () => void;
  onRestore?: () => void;
  onUndo?: () => void;
  onJumpToDossier?: (leadId: string) => void;
  onOpenMapsReview?: (hit: ProspectHit) => void;
}) {
  const meta = bucketMetaById(hit.bucket);
  const restorable = canRestoreExcludedHit(hit) && Boolean(onRestore);
  const undoable = canUndoRestoredHit(hit) && Boolean(onUndo);
  const excerptText = formatReadableExcerpt(hit.excerpt);

  return (
    <Modal
      title={hit.companyName || '（未识别企业名）'}
      subtitle={[hit.country, hit.domain].filter(Boolean).join(' · ') || '候选企业来源详情'}
      onClose={onClose}
      wide
      className="pr-hit-detail-modal"
    >
      <div className="pr-hit-detail-body">
        <div className="pr-between pr-wrap">
          <div className="pr-row pr-wrap">
            <span className={`prospecting-chip is-${meta.tone}`}>{meta.label}</span>
            {hit.restoredFromExcluded && (
              <span className="prospecting-chip is-muted">已从排除捞回</span>
            )}
            {hit.bucket === 'excluded' && hit.hardExcluded && (
              <span className="prospecting-hard-tag">永久禁联不可捞回</span>
            )}
          </div>
          {hit.url && !hit.error && (
            <a
              href={hit.url}
              target="_blank"
              rel="noopener noreferrer"
              className="prospecting-ext-link"
            >
              打开原始出处
              <ArrowSquareOut size={13} aria-hidden="true"/>
            </a>
          )}
        </div>

        <dl className="pr-dl">
          <div className="pr-pair">
            <dt>国家 / 域名</dt>
            <dd>{[hit.country || '—', hit.domain || '—'].join(' · ')}</dd>
          </div>
          <div className="pr-pair">
            <dt>联系方式</dt>
            <dd className="prospecting-mono">
              {[hit.email, hit.phone, hit.whatsapp ? `WhatsApp ${hit.whatsapp}` : '']
                .filter(Boolean)
                .join(' · ') || '—'}
            </dd>
          </div>
          <div className="pr-pair">
            <dt>来源与说明</dt>
            <dd>
              {hit.lineRef ? `${hit.lineRef} · ` : ''}
              {reason || '—'}
            </dd>
          </div>
        </dl>

        <div className="pr-hit-excerpt-box">
          <div className="pr-between">
            <h3>完整来源摘录</h3>
            <span className="pr-dim">{hit.lineRef || '公开记录'}</span>
          </div>
          <div className="pr-excerpt-scroll">
            {excerptText ? (
              <pre className="pr-pre">{excerptText}</pre>
            ) : (
              <p className="pr-dim">该条记录暂无正文摘录。</p>
            )}
          </div>
        </div>

        <div className="modal-actions pr-modal-foot">
          {restorable && onRestore && (
            <Btn quiet disabled={busy} onClick={onRestore}>
              {busy ? '处理中…' : '移回新增'}
            </Btn>
          )}
          {undoable && onUndo && (
            <Btn quiet disabled={busy} onClick={onUndo}>
              <ArrowCounterClockwise size={13} aria-hidden="true"/>
              撤销捞回
            </Btn>
          )}
          {hit.bucket !== 'error' && onOpenMapsReview && (
            <Btn
              quiet
              onClick={() => {
                onClose();
                onOpenMapsReview(hit);
              }}
            >
              <MapPin size={13} aria-hidden="true"/>
              Maps 核对
            </Btn>
          )}
          {hit.leadId && hit.bucket !== 'error' && onJumpToDossier && (
            <Btn
              primary
              onClick={() => {
                onClose();
                onJumpToDossier(hit.leadId!);
              }}
            >
              查看背调
            </Btn>
          )}
          <Btn quiet onClick={onClose}>关闭</Btn>
        </div>
      </div>
    </Modal>
  );
}
