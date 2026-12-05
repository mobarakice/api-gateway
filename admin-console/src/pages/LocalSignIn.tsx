import { useState, type SubmitEvent } from 'react';
import { useLocalLogin } from '../auth/LocalAuth';

/** Username and password sign-in, used when no identity provider is configured (ADR 0025). */
export function LocalSignIn() {
  const { login, notice } = useLocalLogin();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) {
      return;
    }
    setBusy(true);
    setError(undefined);
    login(username.trim(), password).catch((err: unknown) => {
      setBusy(false);
      setPassword('');
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    });
  };

  return (
    <main className="splash" id="main">
      <h1>API Gateway console</h1>
      <p>Sign in with your console account to manage gateway configuration.</p>
      {notice !== undefined && error === undefined && <p className="alert alert-info" role="status">{notice}</p>}
      {error !== undefined && <p className="alert alert-error" role="alert">{error}</p>}
      <form className="login-form" onSubmit={submit} aria-label="Sign in">
        <div className="field">
          <label htmlFor="login-username">Username</label>
          <input id="login-username" name="username" autoComplete="username" autoCapitalize="none"
            spellCheck={false} required maxLength={64} value={username}
            onChange={(e) => { setUsername(e.target.value); }} />
        </div>
        <div className="field">
          <label htmlFor="login-password">Password</label>
          <input id="login-password" name="password" type="password" autoComplete="current-password" required
            maxLength={1024} value={password} onChange={(e) => { setPassword(e.target.value); }} />
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}
