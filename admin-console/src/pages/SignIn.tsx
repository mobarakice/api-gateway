import { useState } from 'react';
import { useOidcSignIn } from '../auth/AuthContext';

export function SignIn() {
  const signIn = useOidcSignIn();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  return (
    <main className="splash" id="main">
      <h1>API Gateway console</h1>
      <p>Sign in with your organisation account to manage gateway configuration.</p>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => {
        setBusy(true);
        signIn().catch((e: unknown) => {
          setBusy(false);
          setError(e instanceof Error ? `Could not reach the identity provider: ${e.message}` : 'Sign-in failed');
        });
      }}>{busy ? 'Redirecting…' : 'Sign in'}</button>
    </main>
  );
}
