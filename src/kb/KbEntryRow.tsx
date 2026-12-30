import {ArrowCounterClockwise, Trash} from '@phosphor-icons/react';
import type {KbEntry} from '../kb-types';
import {useSession} from '../shared/Accounts';
import {Btn, IconBtn} from '../shared/ui';

export function KbEntryRow({
  entry,
  hideTopic = false,
  toggling,
  onEdit,
  onToggleStatus,
  onDelete,
}: {
  entry: KbEntry;
  hideTopic?: boolean;
  toggling: boolean;
  onEdit: () => void;
  onToggleStatus: () => void;
  onDelete: () => void;
}) {
  const canEdit = useSession().user.role === 'admin';
  const isDeprecated = entry.status === 'deprecated';

  return (
    <li className={`kb-entry-row${isDeprecated ? ' is-deprecated' : ''}`}>
      <div className="kb-entry-main">
        <div className="kb-entry-head">
          <strong>{entry.title}</strong>
          {!hideTopic && entry.topic && <span className="kb-pill is-neutral">{entry.topic}</span>}
          <span className="kb-priority-tag kb-num" title="优先级，数值越高越优先">
            P{entry.priority}
          </span>
          {entry.materialScope === 'role' && <span className="kb-pill is-neutral">按角色</span>}
          {entry.tags?.map(tag => (
            <span key={tag} className="kb-pill is-neutral">
              {tag}
            </span>
          ))}
          {isDeprecated && <span className="kb-pill is-muted">已废弃</span>}
        </div>
        <p className="kb-entry-content">{entry.content}</p>
        {(entry.sourceRef || entry.searchAliases) && (
          <div className="kb-entry-meta">
            {entry.sourceRef && <span>来源：{entry.sourceRef}</span>}
            {entry.searchAliases && <span>关键词：{entry.searchAliases}</span>}
          </div>
        )}
      </div>

      {canEdit && (
        <div className="kb-entry-actions">
          <Btn quiet onClick={onEdit}>
            编辑
          </Btn>
          <Btn quiet disabled={toggling} onClick={onToggleStatus}>
            {isDeprecated ? (
              <>
                <ArrowCounterClockwise size={14} aria-hidden="true" />
                恢复
              </>
            ) : (
              '废弃'
            )}
          </Btn>
          <IconBtn label={`删除 ${entry.title}`} onClick={onDelete}>
            <Trash size={15} aria-hidden="true" />
          </IconBtn>
        </div>
      )}
    </li>
  );
}
