import {useEffect, useMemo, useState} from 'react';
import {
  SPECIALIST_ROLE_TEMPLATES,
  type BotRolePresetId,
} from '../bot-role-templates';
import type {BotAccountTakeoverConfig, BotAvatarKey} from '../bot-types';
import {Btn, Modal} from '../shared/ui';
import {BotAvatarIcon} from './BotSettingsView';

const CUSTOM_AVATAR_OPTIONS: readonly {key: BotAvatarKey; label: string}[] = [
  {key: 'robot', label: '助手'},
  {key: 'briefcase', label: '商务'},
  {key: 'chat', label: '沟通'},
  {key: 'file', label: '单证'},
  {key: 'globe', label: '海外'},
  {key: 'sparkle', label: '专业'},
];

export interface RoleTemplateCreatePayload {
  mode: 'template' | 'custom';
  rolePresetId?: BotRolePresetId;
  name?: string;
  description?: string;
  avatar?: BotAvatarKey;
  accountIds?: string[];
  companyId?: string | null;
  materialTags?: string[];
}

export function RoleTemplateModal({
  open,
  isAdmin,
  companies,
  accounts,
  creating,
  error,
  onSubmit,
  onClose,
}: {
  open: boolean;
  isAdmin: boolean;
  companies: readonly {id: string; name: string}[];
  accounts: readonly BotAccountTakeoverConfig[];
  creating: boolean;
  error?: string;
  onSubmit: (payload: RoleTemplateCreatePayload) => Promise<void>;
  onClose: () => void;
}) {
  const visibleTemplates = useMemo(
    () => SPECIALIST_ROLE_TEMPLATES.filter(t => !t.adminOnly || isAdmin),
    [isAdmin],
  );
  const [mode, setMode] = useState<'template' | 'custom'>('template');
  const [selectedPreset, setSelectedPreset] = useState<BotRolePresetId>(
    visibleTemplates[0]?.id ?? 'outbound_hunter',
  );
  const [customName, setCustomName] = useState('');
  const [customDesc, setCustomDesc] = useState('');
  const [customAvatar, setCustomAvatar] = useState<BotAvatarKey>('briefcase');
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState('');
  const [materialTagInput, setMaterialTagInput] = useState('');

  useEffect(() => {
    if (open) return;
    setMode('template');
    setSelectedPreset(visibleTemplates[0]?.id ?? 'outbound_hunter');
    setCustomName('');
    setCustomDesc('');
    setCustomAvatar('briefcase');
    setSelectedAccountIds([]);
    setSelectedCompanyId('');
    setMaterialTagInput('');
  }, [open, visibleTemplates]);

  if (!open) return null;

  const activeTemplate =
    visibleTemplates.find(t => t.id === selectedPreset) ?? visibleTemplates[0];
  const showCompanySelector = companies.length > 1;

  const toggleAccount = (accountId: string) => {
    setSelectedAccountIds(prev =>
      prev.includes(accountId)
        ? prev.filter(id => id !== accountId)
        : [...prev, accountId],
    );
  };

  const handleConfirm = async () => {
    if (creating) return;
    if (mode === 'custom' && isAdmin) {
      const name = customName.trim();
      if (!name) return;
      await onSubmit({
        mode: 'custom',
        name,
        description: customDesc.trim(),
        avatar: customAvatar,
      });
      return;
    }
    const materialTags = materialTagInput
      .split(/[,，、\s]+/)
      .map(item => item.trim())
      .filter(Boolean)
      .slice(0, 16);
    await onSubmit({
      mode: 'template',
      rolePresetId: activeTemplate.id,
      ...(selectedAccountIds.length > 0 ? {accountIds: selectedAccountIds} : {}),
      ...(showCompanySelector && selectedCompanyId ? {companyId: selectedCompanyId} : {}),
      ...(materialTags.length > 0 ? {materialTags} : {}),
    });
  };

  return (
    <Modal
      title="从岗位模板一键启用数字员工"
      onClose={onClose}
      className="role-tpl-modal"
    >
      <div className="role-tpl-body">
        {isAdmin && (
          <div className="role-tpl-mode-tabs" role="tablist" aria-label="创建方式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'template'}
              className={`role-tpl-mode-tab${mode === 'template' ? ' is-active' : ''}`}
              onClick={() => setMode('template')}
            >
              岗位模板（推荐）
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'custom'}
              className={`role-tpl-mode-tab${mode === 'custom' ? ' is-active' : ''}`}
              onClick={() => setMode('custom')}
            >
              自定义空白员工
            </button>
          </div>
        )}

        {error && (
          <div className="role-tpl-error" role="alert">
            {error}
          </div>
        )}

        {mode === 'template' || !isAdmin ? (
          <>
            <div className="role-tpl-grid" role="radiogroup" aria-label="选择岗位模板">
              {visibleTemplates.map(tpl => {
                const selected = activeTemplate?.id === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-role-template={tpl.id}
                    className={`role-tpl-card${selected ? ' is-selected' : ''}`}
                    onClick={() => setSelectedPreset(tpl.id)}
                  >
                    <span className="role-tpl-card-head">
                      <span className="role-tpl-card-icon" aria-hidden="true">
                        <BotAvatarIcon avatar={tpl.avatar} size={16}/>
                      </span>
                      <strong className="role-tpl-card-name">{tpl.name}</strong>
                      {tpl.readOnly && (
                        <span className="role-tpl-badge">仅管理员 · 只读</span>
                      )}
                    </span>
                    <span className="role-tpl-card-desc">{tpl.description}</span>
                  </button>
                );
              })}
            </div>

            <div className="role-tpl-scope">
              {showCompanySelector && (
                <label className="form-field">
                  <span>限定归属工厂（可选，默认全部）</span>
                  <select
                    value={selectedCompanyId}
                    onChange={e => setSelectedCompanyId(e.target.value)}
                  >
                    <option value="">全部公司 / 工厂</option>
                    {companies.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </label>
              )}

              {accounts.length > 0 && (
                <fieldset className="role-tpl-accounts">
                  <legend>限定负责社交账号（可选，默认全部已连账号）</legend>
                  <div className="role-tpl-account-list">
                    {accounts.map(acc => {
                      const checked = selectedAccountIds.includes(acc.accountId);
                      const label = [acc.platform.toUpperCase(), acc.label || acc.displayPhone]
                        .filter(Boolean)
                        .join(' · ');
                      return (
                        <label key={acc.accountId} className="role-tpl-account-item">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleAccount(acc.accountId)}
                          />
                          <span>{label}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              )}

              <label className="form-field">
                <span>负责品类 / 材质标签（可选，逗号分隔）</span>
                <input
                  type="text"
                  maxLength={160}
                  value={materialTagInput}
                  onChange={e => setMaterialTagInput(e.target.value)}
                  placeholder="例如：太阳能灯, 玻璃瓶, 东南亚渠道"
                  autoComplete="off"
                />
              </label>
            </div>
          </>
        ) : (
          <div className="bot-api-form">
            <div className="bots-avatar-picker" role="radiogroup" aria-label="选择图标">
              {CUSTOM_AVATAR_OPTIONS.map(opt => (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={customAvatar === opt.key}
                  aria-label={opt.label}
                  title={opt.label}
                  className={`bots-avatar-opt${customAvatar === opt.key ? ' is-active' : ''}`}
                  onClick={() => setCustomAvatar(opt.key)}
                >
                  <BotAvatarIcon avatar={opt.key} size={16}/>
                </button>
              ))}
            </div>

            <label className="form-field">
              <span>名称</span>
              <input
                type="text"
                maxLength={60}
                value={customName}
                onChange={e => setCustomName(e.target.value)}
                placeholder="例如：欧美大客户跟单专员"
                autoFocus
              />
            </label>

            <label className="form-field">
              <span>岗位职责（可选）</span>
              <input
                type="text"
                maxLength={240}
                value={customDesc}
                onChange={e => setCustomDesc(e.target.value)}
                placeholder="这位数字员工擅长处理哪些业务"
              />
            </label>
          </div>
        )}

        <div className="modal-actions">
          <Btn quiet type="button" disabled={creating} onClick={onClose}>
            取消
          </Btn>
          <Btn
            primary
            type="button"
            disabled={creating || (mode === 'custom' && isAdmin && !customName.trim())}
            onClick={() => void handleConfirm()}
          >
            {creating ? '正在启用…' : mode === 'custom' && isAdmin ? '创建数字员工' : '一键启用'}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}
