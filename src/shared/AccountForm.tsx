import {useEffect, useRef, useState, type FormEvent, type KeyboardEvent} from 'react';
import {Eye, EyeSlash} from '@phosphor-icons/react';
import {
  accountNameError, isValidPhone, MAX_ACCOUNT_LENGTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH,
  normalizePhone, passwordError, PHONE_HINT,
} from '../account-rules';
import {AccountError, accountRequest, readSession, type Session, type User} from './account-client';
import {Btn, coarsePointer, IconBtn, isImeComposing, preventImeSubmit} from './ui';
import {readableError} from './ui-errors';

const labels = {
  identifier: '手机号或成员名称', phone: '手机号', name: '成员名称', password: '密码', confirm: '确认密码',
};
type Field = keyof typeof labels;
type Mode = 'login' | 'setup' | 'register';
const tabs = ['login', 'register'] as const;
const actions = {login: '登录', setup: '创建管理员并进入', register: '注册并进入'};
const loading = {login: '正在登录…', setup: '正在创建管理员…', register: '正在注册…'};

export function AccountForm({session, notice, onSignedIn}: {
  session: Session; notice: string; onSignedIn: (session: Session) => void;
}) {
  const [mode, setMode] = useState<Mode>(session.configured ? 'login' : 'setup');
  const [values, setValues] = useState({identifier: '', phone: '', name: '', password: '', confirm: ''});
  const [visible, setVisible] = useState<Field | null>(null);
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
  const [error, setError] = useState(notice);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const [pendingId, setPendingId] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const login = mode === 'login';
  const showTabs = mode !== 'setup' && session.allowRegistration;
  const fields: Field[] = login ? ['identifier', 'password'] : ['phone', 'name', 'password', 'confirm'];
  const {identifier, name, phone, password, confirm} = values;
  const errors = {
    identifier: accountNameError(identifier, true),
    name: accountNameError(name),
    phone: !phone.trim() ? '请填写手机号' : isValidPhone(phone) ? '' : '大陆填 11 位，其他地区须加 + 国家码',
    password: !password ? '请填写密码' : passwordError(password),
    confirm: !confirm ? '请再输入一次密码' : confirm !== password ? '两次密码不一致' : '',
  };

  useEffect(() => {
    if (!coarsePointer()) form.current?.querySelector<HTMLElement>('input, button[type="submit"]')?.focus();
  }, [pendingId]);
  useEffect(() => {
    if (!busy) return;
    const timeout = window.setTimeout(() => setSlow(true), 1000);
    return () => window.clearTimeout(timeout);
  }, [busy]);

  function switchMode(next: Mode) {
    if (busy || next === mode) return;
    setMode(next);
    setValues({...values, password: '', confirm: ''});
    setVisible(null);
    setTouched({});
    setError('');
  }

  function navigateTabs(e: KeyboardEvent) {
    if (isImeComposing(e) || busy) return;
    const next = e.key === 'Home' ? 'login' : e.key === 'End' ? 'register'
      : ['ArrowLeft', 'ArrowRight'].includes(e.key) ? (login ? 'register' : 'login') : null;
    if (next) {
      e.preventDefault();
      switchMode(next);
      document.getElementById(`auth-${next}`)?.focus();
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const first = fields.find(key => errors[key]);
    if (!pendingId && first) {
      setTouched(Object.fromEntries(fields.map(key => [key, true])));
      form.current?.querySelector<HTMLInputElement>(`[name="${first}"]`)?.focus();
      return;
    }
    setBusy(true);
    setVisible(null);
    if (!pendingId) setError('');
    let id = pendingId;
    try {
      if (!id) {
        const body = login ? {identifier: identifier.trim(), password} : {name: name.trim(), phone: normalizePhone(phone), password};
        const {user} = await accountRequest<{user: User}>(`/api/${mode}`, body);
        if (!user?.id) throw new Error('暂时无法确认账号，请重试。');
        id = user.id;
      }
      onSignedIn(await readSession(id));
    } catch (reason) {
      if (id) {
        // The write completed. Retry only the session read so registration cannot be submitted twice.
        setPendingId(id);
        setValues({...values, identifier: login ? identifier : name, password: '', confirm: ''});
        setError(login ? '暂时无法确认登录状态。' : '账号已创建，暂时无法确认登录状态。');
      } else {
        if (reason instanceof AccountError && mode === 'setup' && reason.status === 409) switchMode('login');
        setError(readableError(reason instanceof Error ? reason.message : '', '暂时无法完成操作，请稍后重试。'));
      }
    } finally {
      setBusy(false);
      setSlow(false);
    }
  }

  if (pendingId) return (
    <form ref={form} className="auth-form" onSubmit={submit} aria-busy={busy}>
      <p role="alert">{error}</p>
      <Btn primary type="submit" disabled={busy}>{slow ? '正在确认…' : '重新确认登录'}</Btn>
      <Btn quiet disabled={busy} onClick={() => {
        setPendingId('');
        setMode('login');
        setTouched({});
        setError('');
      }}>返回登录</Btn>
    </form>
  );

  function field(key: Field) {
    const secret = key === 'password' || key === 'confirm';
    const errorText = touched[key] ? errors[key] : '';
    const shown = visible === key;
    let hint = key === 'phone' ? PHONE_HINT : '';
    if (key === 'password' && !login) {
      hint = password && password.length < MIN_PASSWORD_LENGTH
        ? `还差 ${MIN_PASSWORD_LENGTH - password.length} 位`
        : `${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} 位`;
    }
    return (
      <div key={key} className="form-field">
        <div className="auth-label">
          <label htmlFor={`auth-${key}`}>{labels[key]} <span aria-hidden="true">*</span></label>
          <span id={`hint-${key}`} aria-live="polite" className={errorText ? 'auth-error' : undefined}>
            {errorText || hint}
          </span>
        </div>
        <div className="auth-input">
          <input id={`auth-${key}`} name={key} value={values[key]} required aria-required="true"
            aria-invalid={!!errorText} aria-describedby={`hint-${key}`} readOnly={busy}
            type={secret && !shown ? 'password' : key === 'phone' ? 'tel' : 'text'}
            autoComplete={secret ? login ? 'current-password' : 'new-password' : key === 'phone' ? 'tel' : 'username'}
            autoCapitalize="none" spellCheck={false}
            minLength={secret ? MIN_PASSWORD_LENGTH : 1}
            maxLength={secret ? MAX_PASSWORD_LENGTH : MAX_ACCOUNT_LENGTH}
            onBlur={() => { if (values[key]) setTouched(last => ({...last, [key]: true})); }}
            onChange={e => { setValues({...values, [key]: e.target.value}); setError(''); }}/>
          {secret && (
            <IconBtn label={`${shown ? '隐藏' : '显示'}${labels[key]}`} disabled={busy}
              onClick={() => setVisible(shown ? null : key)}>
              {shown ? <EyeSlash size={18}/> : <Eye size={18}/>}
            </IconBtn>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="auth-content" onKeyDown={e => {
      if (isImeComposing(e) || busy || e.key !== 'Escape') return;
      if (visible) setVisible(null);
      else if (mode === 'register') {
        switchMode('login');
        document.getElementById('auth-login')?.focus();
      }
    }}>
      {showTabs ? (
        <div className="auth-tabs" role="tablist" aria-label="账号操作" onKeyDown={navigateTabs}>
          {tabs.map(tab => (
            <button key={tab} id={`auth-${tab}`} role="tab" type="button" aria-selected={tab === mode}
              aria-controls="auth-fields" tabIndex={tab === mode ? 0 : -1} disabled={busy} onClick={() => switchMode(tab)}>
              {tab === 'login' ? '登录' : '注册成员'}
            </button>
          ))}
        </div>
      ) : <h2 id="auth-heading">{login ? '登录工作台' : '设置首位管理员'}</h2>}
      <div id="auth-fields" role={showTabs ? 'tabpanel' : undefined} aria-labelledby={showTabs ? `auth-${mode}` : 'auth-heading'}>
        <form key={mode} ref={form} className="auth-form" onKeyDown={preventImeSubmit} onSubmit={submit}
          noValidate aria-busy={busy}>
          {mode === 'register' && <p>注册后，你将以成员身份加入此工作台。</p>}
          {fields.map(field)}
          {!login && <p>暂不支持找回密码，请妥善保存。</p>}
          {error && <p role="alert">{error}</p>}
          <Btn type="submit" primary disabled={busy}>
            <span aria-live="polite">{slow ? loading[mode] : actions[mode]}</span>
          </Btn>
          {login && !showTabs && <p>没有账号？请联系工作台管理员添加。</p>}
        </form>
      </div>
    </div>
  );
}
