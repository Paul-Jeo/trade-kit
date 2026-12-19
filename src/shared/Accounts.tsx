import {createContext, useContext, useEffect, useState, type ReactNode} from 'react';
import {accountRequest, type Session, type User} from './account-client';
import {draftOwnerKey} from '../persistence';
import {BrandMark} from './BrandMark';
import {SettingsBand, SettingsHeader} from './SettingsFrame';
import {Badge, Btn, preventImeSubmit} from './ui';
import {readableError} from './ui-errors';

// openAccess: the workspace runs without accounts, so login, members and sign-out are hidden.
type WorkspaceSession = Session & {workspaceId?: string};
const SessionContext = createContext<{user: User; openAccess: boolean; ownerKey: string; logout: () => Promise<void>}>(null!);
export const useSession = () => useContext(SessionContext);

export function AccountGate({children}: {children: ReactNode}) {
  const [session, setSession] = useState<WorkspaceSession | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void accountRequest<WorkspaceSession>('/api/session')
      .then(s => {
        if (!active) return;
        if (s.user && !draftOwnerKey(s)) throw new Error('无法确认登录状态，请重试。');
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

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setBusy(true);
    setError('');
    try {
      const {user} = await accountRequest<{user: User}>(session.configured ? '/api/login' : '/api/setup', {name, password});
      const verified = await accountRequest<WorkspaceSession>('/api/session');
      if (verified.user?.id !== user.id || !draftOwnerKey(verified)) throw new Error('请重新登录');
      window.dispatchEvent(new Event('trade-kit-session-changed'));
      setSession(verified);
      setPassword('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '登录失败');
    } finally {
      setBusy(false);
    }
  }

  if (session?.user) {
    const ownerKey = draftOwnerKey(session);
    return (
      <SessionContext.Provider
        key={ownerKey}
        value={{
          ownerKey,
          user: session.user,
          openAccess: !!session.openAccess,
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
    <main className="account-screen">
      <section className="account-card">
        <div className="account-brand">
          <BrandMark size={28}/>
          <span>Vela</span>
        </div>
        <h1>{session ? (session.configured ? '登录工作台' : '设置首位管理员') : '正在连接工作台…'}</h1>
        {error && <div className="validation" role="alert">{readableError(error, '暂时无法完成账号操作，请稍后重试。')}</div>}
        {session ? (
          <form onKeyDown={preventImeSubmit} onSubmit={submit}>
            <label className="form-field">
              <span>成员名称</span>
              <input
                autoComplete="username"
                spellCheck={false}
                value={name}
                onChange={e => setName(e.target.value)}
                minLength={1}
                maxLength={80}
                required
              />
            </label>
            <label className="form-field">
              <span>密码</span>
              <input
                type="password"
                autoComplete={session.configured ? 'current-password' : 'new-password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
                minLength={10}
                maxLength={200}
                required
              />
            </label>
            {!session.configured && <small>密码至少 10 位，请妥善保存（当前不提供密码找回）。</small>}
            <button type="submit" className="btn primary full-width" disabled={busy}>
              {busy ? '正在提交…' : session.configured ? '登录' : '建立管理员并进入'}
            </button>
          </form>
        ) : (
          error && <button type="button" className="btn" onClick={() => setAttempt(x => x + 1)}>重新连接</button>
        )}
      </section>
    </main>
  );
}

export function Members() {
  const [members, setMembers] = useState<(User & {createdAt: string})[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<User['role']>('member');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void accountRequest<{members?: typeof members}>('/api/members')
      .then(r => { if (active) { setMembers(Array.isArray(r.members) ? r.members : []); setError(''); setLoaded(true); } })
      .catch(e => { if (active) { setError(e.message); setLoaded(true); } });
    return () => { active = false; };
  }, [attempt]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await accountRequest('/api/members', {name, password, role});
      setName('');
      setPassword('');
      setAttempt(x => x + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : '添加失败');
    } finally {
      setBusy(false);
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
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="st-empty-note">{loaded ? '暂无成员。' : '正在读取成员列表…'}</p>
        )}
      </SettingsBand>

      <SettingsBand title="添加成员" help="密码由管理员设置（至少 10 位）。当前不提供成员删除或密码找回。">
        <form onKeyDown={preventImeSubmit} onSubmit={add} className="st-band-body">
          <div className="form-grid two">
            <label className="form-field">
              <span>成员名称</span>
              <input
                required
                minLength={1}
                maxLength={80}
                spellCheck={false}
                value={name}
                onChange={e => setName(e.target.value)}
                autoComplete="off"
                placeholder="例如：林晓雯…"
              />
            </label>
            <label className="form-field">
              <span>初始密码</span>
              <input
                type="password"
                required
                minLength={10}
                maxLength={200}
                value={password}
                onChange={e => setPassword(e.target.value)}
                autoComplete="new-password"
                placeholder="至少 10 位密码…"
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
    </section>
  );
}
