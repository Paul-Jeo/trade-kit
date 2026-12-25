import {ArrowCounterClockwise} from '@phosphor-icons/react';
import type {DiffSegment, OutreachEditorForm} from './outreach-state';

function renderDiffSegments(
  segments: readonly DiffSegment[],
  mode: 'both' | 'original_only',
) {
  return segments.map((seg, index) => {
    if (seg.kind === 'same') {
      return <span key={index}>{seg.text}</span>;
    }
    if (seg.kind === 'removed') {
      return (
        <del key={index} className="prospecting-diff-del">
          {seg.text}
        </del>
      );
    }
    if (mode === 'original_only') return null;
    return (
      <ins key={index} className="prospecting-diff-add">
        {seg.text}
      </ins>
    );
  });
}

export function OutreachEditorPane({
  diffLayout,
  subjectDiff,
  bodyDiff,
  form,
  hasEdits,
  isReadOnly,
  onRestoreModel,
  onChangeSubject,
  onChangeBody,
}: {
  diffLayout: 'none' | 'split' | 'inline';
  subjectDiff: readonly DiffSegment[];
  bodyDiff: readonly DiffSegment[];
  form: OutreachEditorForm;
  hasEdits: boolean;
  isReadOnly: boolean;
  onRestoreModel: () => void;
  onChangeSubject: (value: string) => void;
  onChangeBody: (value: string) => void;
}) {
  return (
    <div
      className={`prospecting-editor-grid${diffLayout === 'split' ? ' is-split' : ''}`}
    >
      {diffLayout === 'split' && (
        <div
          className="prospecting-editor-pane is-model"
          aria-label="模型初稿只读对照"
        >
          <div className="prospecting-pane-label">
            <span>模型初稿（只读保留）</span>
            <span className="prospecting-muted-note">
              {hasEdits ? '已标出被修改片段' : '与当前人工稿一致'}
            </span>
          </div>
          <div className="prospecting-model-subject">
            <strong>主题：</strong>
            <span>{renderDiffSegments(subjectDiff, 'original_only')}</span>
          </div>
          <div className="prospecting-model-body">
            {renderDiffSegments(bodyDiff, 'original_only')}
          </div>
        </div>
      )}

      <div className="prospecting-editor-pane">
        <div className="prospecting-pane-label">
          <span>人工编辑稿</span>
          <div className="prospecting-pane-label-ops">
            {hasEdits && !isReadOnly && (
              <button
                type="button"
                className="prospecting-link-btn"
                onClick={onRestoreModel}
              >
                <ArrowCounterClockwise size={11} aria-hidden="true"/>
                恢复为模型初稿
              </button>
            )}
          </div>
        </div>

        {diffLayout === 'inline' && (
          <div
            className="prospecting-inline-diff"
            aria-label="与模型初稿行内对照"
          >
            <div className="prospecting-inline-diff-head">
              <span>与模型初稿行内对照（只读）</span>
              <span className="prospecting-muted-note">
                {hasEdits ? '红线为初稿删改，绿底为人工新增' : '与模型初稿一致'}
              </span>
            </div>
            <div className="prospecting-inline-diff-subject">
              <strong>主题：</strong>
              {renderDiffSegments(subjectDiff, 'both')}
            </div>
            <div className="prospecting-inline-diff-body">
              {renderDiffSegments(bodyDiff, 'both')}
            </div>
          </div>
        )}

        <label className="form-field">
          <span>邮件主题</span>
          <input
            type="text"
            name="editedSubject"
            autoComplete="off"
            disabled={isReadOnly}
            value={form.editedSubject}
            onChange={e => onChangeSubject(e.target.value)}
            placeholder="填写简明外贸开发信主题…"
          />
        </label>

        <label className="form-field prospecting-body-field">
          <span>邮件正文</span>
          <textarea
            name="editedBody"
            rows={9}
            disabled={isReadOnly}
            value={form.editedBody}
            onChange={e => onChangeBody(e.target.value)}
            placeholder="填写首封开发信正文，避免最低价、交期保证或未替换占位符…"
          />
        </label>
      </div>
    </div>
  );
}
