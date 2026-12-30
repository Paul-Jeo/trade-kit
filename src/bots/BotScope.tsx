import {useState} from 'react';
import {normalizeBotCoreGrants, type BotCoreGrantsV2} from '../bot-grants';
import type {BotProfile, BotAccountTakeoverConfig} from '../bot-types';
import {
  setCoreGrantsAccountIds, setCoreGrantsAllowAllAccounts,
  setCoreGrantsAllowAllCompanies, setCoreGrantsCompanyIds,
} from './bots-layout';

type Option = {id: string; name: string};
type Scope = {bot: BotProfile; companies: readonly Option[]; accounts: readonly BotAccountTakeoverConfig[]};

function accountChoices(accounts: Scope['accounts']) {
  return accounts.map(a => ({id: a.accountId, name: [a.platform, a.label || a.displayPhone].filter(Boolean).join(' · ')}));
}

export function scopeSummary({bot, companies, accounts}: Scope) {
  const g = normalizeBotCoreGrants(bot.coreGrants);
  if (!g.enabled) return '业务数据访问已关闭';
  function label(kind: string, all: boolean, ids: string[], items: readonly Option[]) {
    if (all) return '全部' + kind;
    if (!ids.length) return '未授权' + kind;
    if (ids.length === 1) return items.find(item => item.id === ids[0])?.name || '指定' + kind;
    return `${ids.length} 个${kind}`;
  }
  return label('公司', g.allowAllCompanies, g.companyIds, companies) + ' · ' +
    label('社交账号', g.allowAllAccounts, g.accountIds, accountChoices(accounts));
}

function ScopeChoices({title, choices, all, ids, change}: {
  title: string;
  choices: readonly Option[];
  all: boolean;
  ids: string[];
  change: (ids: string[] | null) => void;
}) {
  const missing = ids.filter(id => !choices.some(item => item.id === id));
  return (
    <fieldset className="bots-scope-options">
      <legend>{title}</legend>
      <label>
        <input type="checkbox" checked={all} onChange={() => change(all ? [] : null)}/>
        全部{title}
      </label>
      {choices.map(({id, name}) => (
        <label key={id}>
          <input type="checkbox" checked={ids.includes(id)}
            onChange={e => change(e.target.checked ? [...ids, id] : ids.filter(value => value !== id))}/>
          <span>{name}</span>
        </label>
      ))}
      {missing.length > 0 && (
        <button className="btn quiet" type="button" onClick={() => change(ids.filter(id => !missing.includes(id)))}>
          移除 {missing.length} 个不可用的{title}
        </button>
      )}
    </fieldset>
  );
}

export function BotScope({bot, companies, accounts, saving, save, expanded, loading, unavailable, retry}: Scope & {
  loading: boolean;
  unavailable: boolean;
  retry: () => void;
  saving: boolean;
  save: (grants: BotCoreGrantsV2, version: number) => Promise<boolean>;
  expanded: boolean;
}) {
  const [draft, setDraft] = useState<{grants: BotCoreGrantsV2; version: number} | null>(null);
  const grants = draft?.grants ?? normalizeBotCoreGrants(bot.coreGrants);
  const version = draft?.version ?? bot.scopeVersion ?? 1;
  const changed = version !== (bot.scopeVersion ?? 1);
  return (
    <details className="bots-disclosure" open={expanded || Boolean(draft)}>
      <summary className="bots-disclosure-summary">
        <span className="bot-row-copy">
          <strong className="bot-row-title">公司与社交账号授权范围</strong>
          <span className="bot-row-desc">{scopeSummary({bot, companies, accounts})}</span>
        </span>
      </summary>
      <fieldset className="bots-scope-options" disabled={saving}>
        <ScopeChoices title="公司" choices={companies} all={grants.allowAllCompanies} ids={grants.companyIds}
          change={ids => setDraft({version, grants: ids ? setCoreGrantsCompanyIds(grants, ids) : setCoreGrantsAllowAllCompanies(grants, true)})}/>
        {loading ? <p role="status">正在读取社交账号…</p> : unavailable ? (
          <button type="button" className="btn quiet" onClick={retry}>重新读取社交账号</button>
        ) : (
          <ScopeChoices title="社交账号" choices={accountChoices(accounts)} all={grants.allowAllAccounts} ids={grants.accountIds}
            change={ids => setDraft({version, grants: ids ? setCoreGrantsAccountIds(grants, ids) : setCoreGrantsAllowAllAccounts(grants, true)})}/>
        )}
        {changed && <p role="alert">授权已变更，请取消草稿后重新选择。</p>}
        {draft && (
          <div>
            <button className="btn" type="button" disabled={changed}
              onClick={async () => { if (await save(grants, version)) setDraft(null); }}>
              {saving ? '保存中…' : '保存授权范围'}
            </button>
            <button className="btn quiet" type="button" onClick={() => setDraft(null)}>取消</button>
          </div>
        )}
      </fieldset>
    </details>
  );
}
