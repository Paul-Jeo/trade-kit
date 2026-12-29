import {createContext, useContext, useEffect, useState, type ReactNode} from 'react';
import {Trash} from '@phosphor-icons/react';
import {isValidPhone, MAX_ACCOUNT_LENGTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, normalizePhone, PHONE_HINT} from '../account-rules';
import {accountRequest, readSession, type Session, type User} from './account-client';
import {AccountForm} from './AccountForm';
import {draftOwnerKey} from '../persistence';
import {BrandMark} from './BrandMark';
import {SettingsBand, SettingsHeader} from './SettingsFrame';
import {useStore} from './store-context';
import {Badge, Btn, Modal, preventImeSubmit} from './ui';
import {readableError} from './ui-errors';

// openAccess: the workspace runs without accounts, so login, members and sign-out are hidden.
// standalone: local single-user desktop mode; admin holds local access without team management or sign-out.
const SessionContext = createContext<{
  user: User;
  openAccess: boolean;
  standalone: boolean;
  ownerKey: string;
  logout: () => Promise<void>;
}>(null!);
export const useSession = () => useContext(SessionContext);

export function AccountGate({children}: {children: ReactNode}) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void readSession()
      .then(s => {
        if (!active) return;
        setSession(s);
        setError('');
      })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    const expired = () => {
      setSession(s => s ? {...s, user: null} : s);
      setError('登录已过期，请重新登录。本页待保存内容仍在浏览器保留。');
    };
    window.addEventListener('trade-kit-session-expired', expired);
    return () => window.removeEventListener('trade-kit-session-expired', expired);
  }, []);

  if (session?.user) {
    const ownerKey = draftOwnerKey(session);
    return (
      <SessionContext.Provider
        key={ownerKey}
        value={{
          ownerKey,
          user: session.user,
          openAccess: !!session.openAccess,
          standalone: !!session.standalone,
          logout: async () => {
            const response = await fetch('/api/logout', {
              method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}', redirect: 'error',
            });
            if (!response.ok && response.status !== 401) throw new Error('退出失败，请重试。');
            window.dispatchEvent(new Event('trade-kit-session-changed'));
            setSession({...session, user: null});
          },
        }}
      >
        {children}
      </SessionContext.Provider>
    );
  }

  return (
    <main className="account-screen auth-screen">
      <section className="auth-panel" aria-labelledby="auth-title">
        <header>
          <BrandMark size={36}/>
          <div>
            <h1 id="auth-title">Vela <span>外贸工作台</span></h1>
            <p>{window.location.host}</p>
          </div>
        </header>
        {session ? (
          <AccountForm session={session} notice={error} onSignedIn={verified => {
            window.dispatchEvent(new Event('trade-kit-session-changed'));
            setError('');
            setSession(verified);
          }}/>
        ) : error ? (
          <>
            <p role="alert">{readableError(error, '暂时无法连接工作台，请稍后重试。')}</p>
            <Btn primary onClick={() => { setError(''); setAttempt(x => x + 1); }}>重新连接</Btn>
          </>
        ) : <p role="status">正在连接工作台…</p>}
      </section>
    </main>
  );
}

type MemberRecord = User & {createdAt: string; hasBusinessData?: boolean};

export function Members() {
  const {user} = useSession();
  const {notify} = useStore();
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<User['role']>('member');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [hoveredDeleteId, setHoveredDeleteId] = useState('');
  const [removing, setRemoving] = useState<MemberRecord | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState('');

  useEffect(() => {
    let active = true;
    void accountRequest<{members?: MemberRecord[]}>('/api/members')
      .then(r => { if (active) { setMembers(Array.isArray(r.members) ? r.members : []); setError(''); setLoaded(true); } })
      .catch(e => { if (active) { setError(e.message); setLoaded(true); } });
    return () => { active = false; };
  }, [attempt]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!isValidPhone(phone)) {
      setError(`请填写有效的手机号，${PHONE_HINT}。`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await accountRequest('/api/members', {name, phone: normalizePhone(phone), password, role});
      setPhone('');
      setName('');
      setPassword('');
      setAttempt(x => x + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : '添加失败');
    } finally {
      setBusy(false);
    }
  }

  async function confirmRemove() {
    if (!removing || removeBusy) return;
    setRemoveBusy(true);
    setRemoveError('');
    try {
      const response = await fetch(`/api/members/${encodeURIComponent(removing.id)}`, {
        method: 'DELETE',
        headers: {'Content-Type': 'application/json'},
        body: '{}',
        redirect: 'error',
      });
      const payload = await response.json().catch(() => ({})) as {
        ok?: boolean;
        mode?: 'deleted' | 'deactivated';
        transferredAccounts?: number;
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || '删除成员失败，请稍后重试。');
      const removedName = removing.name;
      setRemoving(null);
      setRemoveError('');
      setAttempt(x => x + 1);
      if (payload.mode === 'deactivated') {
        const suffix = payload.transferredAccounts
          ? `，已停用并将 ${payload.transferredAccounts} 个聊天账号移交当前管理员`
          : '，历史数据已保留';
        notify(`已移除成员「${removedName}」并注销登录权限${suffix}。`);
      } else {
        notify(`已删除成员「${removedName}」。`);
      }
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : '删除成员失败，请稍后重试。');
    } finally {
      setRemoveBusy(false);
    }
  }

  return (
    <section className="panel members-panel">
      <SettingsHeader
        title="成员"
        help="管理员负责公司资料、模板与成员管理；成员负责日常订单、报价填写与查看。"
      />

      {error && (
        <div role="alert" className="validation">
          {readableError(error, '暂时无法完成账号操作，请稍后重试。')}
          <Btn onClick={() => setAttempt(x => x + 1)}>重新读取</Btn>
        </div>
      )}

      <SettingsBand title="当前成员">
        {members.length ? (
          <ul className="st-list">
            {members.map(m => (
              <li className="st-list-row" key={m.id}>
                <div className="st-list-main">
                  <span className={`st-row-icon is-avatar${m.role === 'admin' ? ' is-active' : ''}`} aria-hidden="true">
                    {(m.name.trim()[0] || 'U').toUpperCase()}
                  </span>
                  <div className="st-row-info">
                    <div className="st-row-title">
                      <strong>{m.name}</strong>
                      <Badge color={m.role === 'admin' ? 'blue' : undefined}>
                        {m.role === 'admin' ? '管理员' : '成员'}
                      </Badge>
                    </div>
                    {m.phone && <span className="st-row-sub">{m.phone}</span>}
                  </div>
                </div>
                {m.id !== user.id && (
                  <div className="row-actions">
                    <button
                      type="button"
                      className={`btn quiet${hoveredDeleteId === m.id ? ' is-danger-text' : ''}`}
                      onMouseEnter={() => setHoveredDeleteId(m.id)}
                      onMouseLeave={() => setHoveredDeleteId(current => current === m.id ? '' : current)}
                      onFocus={() => setHoveredDeleteId(m.id)}
                      onBlur={() => setHoveredDeleteId(current => current === m.id ? '' : current)}
                      onClick={() => {
                        setRemoveError('');
                        setRemoving(m);
                      }}
                    >
                      <Trash size={14} aria-hidden="true"/>
                      <span>删除</span>
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="st-empty-note">{loaded ? '暂无成员。' : '正在读取成员列表…'}</p>
        )}
      </SettingsBand>

      <SettingsBand title="添加成员" help={`初始密码至少 ${MIN_PASSWORD_LENGTH} 位，请妥善保存。暂不支持找回密码。`}>
        <form onKeyDown={preventImeSubmit} onSubmit={add} className="st-band-body">
          <div className="form-grid two">
            <label className="form-field">
              <span>成员名称</span>
              <input
                required
                minLength={1}
                maxLength={MAX_ACCOUNT_LENGTH}
                spellCheck={false}
                value={name}
                onChange={e => setName(e.target.value)}
                autoComplete="off"
                placeholder="例如：林晓雯…"
              />
            </label>
            <label className="form-field">
              <span>手机号</span>
              <input type="tel" required autoComplete="off" value={phone} onChange={e => setPhone(e.target.value)}
                placeholder={PHONE_HINT}/>
            </label>
            <label className="form-field">
              <span>初始密码</span>
              <input
                type="password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                maxLength={MAX_PASSWORD_LENGTH}
                value={password}
                onChange={e => setPassword(e.target.value)}
                autoComplete="new-password"
                placeholder={`至少 ${MIN_PASSWORD_LENGTH} 位密码`}
              />
            </label>
            <label className="form-field">
              <span>角色权限</span>
              <select value={role} onChange={e => setRole(e.target.value as User['role'])}>
                <option value="member">成员 · 填写订单和报价</option>
                <option value="admin">管理员 · 模板与成员管理</option>
              </select>
            </label>
          </div>
          <div className="row-actions">
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? '正在添加…' : '添加成员'}
            </button>
          </div>
        </form>
      </SettingsBand>

      {removing && (
        <Modal
          title={removing.hasBusinessData ? '移除成员并保留历史数据' : '删除成员'}
          onClose={() => {
            if (removeBusy) return;
            setRemoving(null);
            setRemoveError('');
          }}
          closeDisabled={removeBusy}
        >
          <p>
            {removing.hasBusinessData
              ? `成员「${removing.name}」名下已有聊天账号或历史记录。确认移除后将立即注销其登录权限，并将相关聊天账号停用后移交管理员以完整保留历史客户与聊天数据。`
              : `确定删除成员「${removing.name}」？删除后该账号立即无法登录。`}
          </p>
          {removeError && (
            <div role="alert" className="validation">
              {readableError(removeError, '删除成员失败，请稍后重试。')}
            </div>
          )}
          <div className="row-actions">
            <Btn
              disabled={removeBusy}
              onClick={() => {
                setRemoving(null);
                setRemoveError('');
              }}
            >
              取消
            </Btn>
            <Btn danger disabled={removeBusy} onClick={() => void confirmRemove()}>
              {removeBusy ? '正在处理…' : removing.hasBusinessData ? '确认移除' : '确认删除'}
            </Btn>
          </div>
        </Modal>
      )}
    </section>
  );
}
