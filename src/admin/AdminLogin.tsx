import { useRef, useState, type FormEvent } from 'react';

import { VersionMark } from '../components/VersionMark';
import { checkAdminKey, saveAdminKey } from './adminApi';

/**
 * /admin without a key in this tab: a single key input. The backend checks the key
 * (GET /api/admin/sessions); a correct one is kept in sessionStorage for this tab.
 */
export function AdminLogin({ onLogin }: { onLogin: (key: string) => void }) {
  const [key, setKey] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = key.trim();
    if (!value || checking) return;
    setChecking(true);
    setError(null);
    const result = await checkAdminKey(value);
    setChecking(false);
    if (result === 'admin') {
      saveAdminKey(value);
      onLogin(value);
      return;
    }
    setError(result === 'not-admin' ? 'Wrong key' : 'Server unreachable, try again');
    // The input was disabled while checking; give it the focus back once it is enabled again.
    setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  };

  return (
    <div className="message">
      <form className="admin-login" onSubmit={submit}>
        <div className="brand big">TAB</div>
        <h1>Admin</h1>
        <input
          ref={inputRef}
          className="admin-search admin-login-input"
          type="password"
          placeholder="Admin key"
          autoComplete="current-password"
          autoFocus
          value={key}
          disabled={checking}
          onChange={(e) => {
            setKey(e.target.value);
            setError(null);
          }}
          aria-invalid={error === 'Wrong key'}
          aria-describedby="admin-login-error"
        />
        <button className="pill pill-go admin-login-button" type="submit" disabled={checking || !key.trim()}>
          {checking ? 'Checking…' : 'Open dashboard'}
        </button>
        <p id="admin-login-error" className="admin-error small" role="alert">
          {error ?? ' '}
        </p>
      </form>
      <VersionMark />
    </div>
  );
}
