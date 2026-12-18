import {useState} from 'react';
import {
  CRM_TAG_DIMENSIONS, type CrmTagDefinition, type CrmTagDimension, type CrmTagTone,
} from '../crm-domain';
import {uid} from '../domain';
import {CRM_TAG_DIMENSION_LABELS} from '../shared/crm-view-model';
import {Btn, Modal} from '../shared/ui';

const TAG_TONES: readonly {value: CrmTagTone; label: string}[] = [
  {value: 'slate', label: '中性灰'},
  {value: 'sky', label: '浅蓝'},
  {value: 'indigo', label: '靛蓝'},
  {value: 'teal', label: '青绿'},
  {value: 'emerald', label: '翠绿'},
  {value: 'amber', label: '琥珀'},
  {value: 'orange', label: '橙色'},
  {value: 'violet', label: '紫灰'},
  {value: 'rose', label: '玫红'},
];

export function TagManagerModal({
  catalog,
  onSaveTag,
  onClose,
}: {
  catalog: readonly CrmTagDefinition[];
  onSaveTag: (tag: CrmTagDefinition) => Promise<boolean>;
  onClose: () => void;
}) {
  const [dimension, setDimension] = useState<CrmTagDimension>('interest');
  const [label, setLabel] = useState('');
  const [aliasesText, setAliasesText] = useState('');
  const [tone, setTone] = useState<CrmTagTone>('sky');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleCreate() {
    const trimmed = label.trim();
    if (!trimmed) {
      setError('请输入标签名称');
      return;
    }
    const exists = catalog.some(
      t => t.dimension === dimension && t.label.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (exists) {
      setError('同维度下已有同名标签');
      return;
    }
    const aliases = aliasesText
      .split(/[,，、]/)
      .map(s => s.trim())
      .filter(Boolean);
    setSaving(true);
    setError('');
    try {
      const ok = await onSaveTag({
        id: `custom:${dimension}:${uid()}`,
        dimension,
        label: trimmed,
        aliases,
        tone,
        system: false,
        disabled: false,
      });
      if (ok) {
        setLabel('');
        setAliasesText('');
      }
    } finally {
      setSaving(false);
    }
  }

  async function toggleDisabled(tag: CrmTagDefinition) {
    if (saving) return;
    setSaving(true);
    try {
      await onSaveTag({...tag, disabled: !tag.disabled});
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="标签管理" subtitle="统一维护客户与商机标签，停用后的标签不再出现在筛选与统计中。" onClose={() => { if (!saving) onClose(); }}>
      <div className="crm-tag-manager">
        <div className="crm-tag-create">
          <div className="crm-form-2">
            <label className="form-field">
              <span>所属维度</span>
              <select disabled={saving} value={dimension} onChange={e => setDimension(e.target.value as CrmTagDimension)}>
                {CRM_TAG_DIMENSIONS.map(d => (
                  <option key={d} value={d}>{CRM_TAG_DIMENSION_LABELS[d]}</option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>标签色调</span>
              <select disabled={saving} value={tone} onChange={e => setTone(e.target.value as CrmTagTone)}>
                {TAG_TONES.map(t => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>标签名称 *</span>
              <input
                disabled={saving}
                maxLength={60}
                value={label}
                onChange={e => { setLabel(e.target.value); setError(''); }}
                placeholder="例如：太阳能板、东南亚老客"
              />
            </label>
            <label className="form-field">
              <span>别名（逗号分隔，可选）</span>
              <input
                disabled={saving}
                maxLength={120}
                value={aliasesText}
                onChange={e => setAliasesText(e.target.value)}
                placeholder="例如：PV, Solar"
              />
            </label>
          </div>
          {error && <p className="inline-error" role="alert">{error}</p>}
          <div className="crm-tag-create-actions">
            <Btn primary disabled={saving} onClick={() => void handleCreate()}>
              {saving ? '保存中…' : '新建标签'}
            </Btn>
          </div>
        </div>

        <div className="crm-tag-groups">
          {CRM_TAG_DIMENSIONS.map(dim => {
            const items = catalog.filter(t => t.dimension === dim);
            if (!items.length) return null;
            return (
              <section key={dim} className="crm-tag-group">
                <h4>{CRM_TAG_DIMENSION_LABELS[dim]}</h4>
                <ul className="crm-tag-list">
                  {items.map(tag => (
                    <li key={tag.id} className={tag.disabled ? 'is-disabled' : ''}>
                      <div className="crm-tag-row-info">
                        <span className={`crm-pill-sm is-${tag.tone}`}>{tag.label}</span>
                        {tag.aliases.length > 0 && <small>{tag.aliases.join(' / ')}</small>}
                        {tag.disabled && <small className="crm-tag-state">已停用</small>}
                      </div>
                      <button
                        type="button"
                        className="btn quiet crm-op-btn"
                        disabled={saving || tag.id === 'volume:unclassified'}
                        onClick={() => void toggleDisabled(tag)}
                      >
                        {tag.disabled ? '启用' : '停用'}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>

        <div className="modal-actions">
          <Btn disabled={saving} onClick={onClose}>完成</Btn>
        </div>
      </div>
    </Modal>
  );
}
