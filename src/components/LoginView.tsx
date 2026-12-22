import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, Eye, EyeOff, Loader2 } from 'lucide-react';
import { login } from '../lib/api';
import type { LoginRequest, SessionResponse } from '../../shared/contracts';

type LoginMode = 'account' | 'token';

export function inferDefaultNasUrl(
  defaultNasUrl?: string,
  loc?: Pick<Location, 'hostname'>,
): string {
  const preset = typeof defaultNasUrl === 'string' ? defaultNasUrl.trim() : '';
  if (preset) return preset;
  const locationLike = loc ?? (typeof window !== 'undefined' ? window.location : undefined);
  const hostname = typeof locationLike?.hostname === 'string' ? locationLike.hostname.trim() : '';
  if (!hostname) return '';
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]') {
    return '';
  }
  return `http://${hostname}:5055`;
}

export interface LoginViewProps {
  defaultNasUrl?: string;
  nasUrlLocked?: boolean;
  onSuccess: (session: SessionResponse) => void;
}

export function LoginView({ defaultNasUrl, nasUrlLocked, onSuccess }: LoginViewProps) {
  const [mode, setMode] = useState<LoginMode>('account');
  const [nasUrl, setNasUrl] = useState(() => inferDefaultNasUrl(defaultNasUrl));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (nasUrlLocked && defaultNasUrl) {
      setNasUrl(defaultNasUrl);
    }
  }, [nasUrlLocked, defaultNasUrl]);

  const switchMode = (next: LoginMode) => {
    if (submitting || next === mode) return;
    setMode(next);
    setError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);

    const trimmedNasUrl = nasUrl.trim();
    if (!trimmedNasUrl) {
      setError('请填写 NAS 地址');
      return;
    }

    let payload: LoginRequest;
    if (mode === 'account') {
      if (!username.trim()) {
        setError('请填写极空间账号或手机号');
        return;
      }
      if (!password) {
        setError('请填写密码');
        return;
      }
      payload = { nasUrl: trimmedNasUrl, username: username.trim(), password };
    } else {
      if (!token.trim()) {
        setError('请粘贴极空间 Token');
        return;
      }
      payload = { nasUrl: trimmedNasUrl, token: token.trim() };
    }

    setSubmitting(true);
    try {
      const session = await login(payload);
      onSuccess(session);
    } catch (err) {
      const message = err instanceof Error ? err.message.trim() : '';
      setError(message || '登录失败，请检查 NAS 地址与登录凭据后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <header className="login-brand">
          <div className="login-brand-mark" aria-hidden="true">
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2 5.5A1.5 1.5 0 0 1 3.5 4H8a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2V5.5Z" />
              <path d="M22 5.5A1.5 1.5 0 0 0 20.5 4H16a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7V5.5Z" />
              <path d="M12 8v12" />
            </svg>
          </div>
          <h1 className="login-brand-title">极阅读 · PC 网页端</h1>
          <p className="login-brand-sub">LITERARY EDITORIAL READER</p>
        </header>

        <div className="login-tabs" role="tablist" aria-label="登录方式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'account'}
            className={`login-tab${mode === 'account' ? ' active' : ''}`}
            onClick={() => switchMode('account')}
          >
            账号登录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'token'}
            className={`login-tab${mode === 'token' ? ' active' : ''}`}
            onClick={() => switchMode('token')}
          >
            Token 登录
          </button>
        </div>

        <form className="login-form" onSubmit={handleSubmit} noValidate>
          <div className="login-field">
            <label className="login-label" htmlFor="login-nas-url">
              NAS 地址
            </label>
            <div className="login-input-wrap">
              <input
                id="login-nas-url"
                className="login-input"
                type="url"
                inputMode="url"
                autoComplete="url"
                spellCheck={false}
                placeholder="http://192.168.1.100:5055"
                value={nasUrl}
                onChange={(e) => setNasUrl(e.target.value)}
                disabled={submitting}
                readOnly={nasUrlLocked}
                aria-readonly={nasUrlLocked ? 'true' : undefined}
              />
            </div>
            {nasUrlLocked && (
              <p className="login-hint">已由服务端环境变量 ZSPACE_URL 锁定</p>
            )}
          </div>

          {mode === 'account' ? (
            <>
              <div className="login-field">
                <label className="login-label" htmlFor="login-username">
                  极空间账号 / 手机号
                </label>
                <div className="login-input-wrap">
                  <input
                    id="login-username"
                    className="login-input"
                    type="text"
                    autoComplete="username"
                    spellCheck={false}
                    placeholder="请输入极空间账号或手机号"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={submitting}
                  />
                </div>
              </div>

              <div className="login-field">
                <label className="login-label" htmlFor="login-password">
                  密码
                </label>
                <div className="login-input-wrap">
                  <input
                    id="login-password"
                    className="login-input has-trailing"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="请输入登录密码"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={submitting}
                  />
                  <button
                    type="button"
                    className="login-eye"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    title={showPassword ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="login-field">
              <label className="login-label" htmlFor="login-token">
                极空间 Token
              </label>
              <div className="login-input-wrap">
                <input
                  id="login-token"
                  className="login-input login-input-mono"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="粘贴极空间 App 中获取的 Token"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  disabled={submitting}
                />
              </div>
              <p className="login-hint">
                在极空间 App 或已登录会话中获取 Token，直接粘贴即可免密登录；Token 仅用于建立本机会话。
              </p>
            </div>
          )}

          {error && (
            <div className="login-error" role="alert">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="btn-primary login-submit" disabled={submitting}>
            {submitting && <Loader2 size={17} className="spin" />}
            {submitting ? '正在登录…' : mode === 'account' ? '登录极阅读' : '使用 Token 登录'}
          </button>
        </form>

        <p className="login-footnote">直连您的极空间 NAS · 书架与阅读进度双向同步</p>
      </div>
    </div>
  );
}

export default LoginView;
