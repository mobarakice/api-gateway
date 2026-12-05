import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AuthContext, type Auth } from './AuthContext';

/**
 * Local sign-in (ADR 0025): username and password go to `POST /admin/v1/auth/login`, which returns an
 * opaque bearer token for an absolute session (60 minutes by default). The token lives in memory
 * only, like OIDC tokens, so a reload or a new tab asks for the password again.
 */
export interface LocalLogin {
  login: (username: string, password: string) => Promise<void>;
  /** Why the sign-in screen is showing (session ended, signed out); undefined on first visit. */
  notice: string | undefined;
}

const LocalLoginContext = createContext<LocalLogin | null>(null);

export function useLocalLogin(): LocalLogin {
  const l = useContext(LocalLoginContext);
  if (l === null) {
    throw new Error('useLocalLogin outside LocalAuthProvider');
  }
  return l;
}

interface Session {
  token: string;
  /** Local clock time (ms) at which the server ends the session. */
  endsAt: number;
}

/** Shown this long before the session ends. */
export const WARN_BEFORE_MS = 5 * 60_000;

function adminUrl(apiBase: string, path: string): string {
  return `${apiBase}/admin/v1/${path}`;
}

function retryText(retryAfter: string | null): string {
  const s = Number(retryAfter);
  if (!Number.isFinite(s) || s <= 0) {
    return 'Try again later.';
  }
  return s < 120 ? `Try again in ${Math.ceil(s)} seconds.` : `Try again in ${Math.ceil(s / 60)} minutes.`;
}

async function requestLogin(apiBase: string, username: string, password: string): Promise<Session> {
  let r: Response;
  try {
    r = await fetch(adminUrl(apiBase, 'auth/login'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ username, password }),
      credentials: 'omit', cache: 'no-store', redirect: 'error',
    });
  } catch {
    throw new Error('The Admin API is unreachable. Check your connection and try again.');
  }
  if (r.status === 401) {
    throw new Error('Wrong username or password.');
  }
  if (r.status === 429) {
    throw new Error(`Too many failed sign-ins. ${retryText(r.headers.get('retry-after'))}`);
  }
  if (r.status === 400) {
    throw new Error('Enter your username and password.');
  }
  if (r.status === 404) {
    throw new Error('The Admin API does not accept password sign-in: it is configured for an identity provider. '
      + 'Ask an operator to fix the console configuration.');
  }
  if (!r.ok) {
    throw new Error(`Sign-in failed (HTTP ${r.status}). Try again.`);
  }
  const body: unknown = await r.json();
  const b = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {};
  if (typeof b.token !== 'string' || !b.token.startsWith('gws_') || typeof b.expiresIn !== 'number'
    || b.expiresIn <= 0) {
    throw new Error('Sign-in failed: unexpected response from the Admin API.');
  }
  // expiresIn, not expiresAt: the browser clock may differ from the server's.
  return { token: b.token, endsAt: Date.now() + b.expiresIn * 1000 };
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function LocalAuthProvider(props: { apiBase: string; children: ReactNode; signedOut: ReactNode }) {
  const { apiBase } = props;
  const [session, setSessionState] = useState<Session | null>(null);
  const [warn, setWarn] = useState(false);
  const [notice, setNotice] = useState<string | undefined>();
  // The API client reads the token synchronously; the ref is updated together with the state.
  const ref = useRef<Session | null>(null);
  const setSession = useCallback((s: Session | null) => {
    ref.current = s;
    setSessionState(s);
    setWarn(false);
  }, []);

  const expire = useCallback(() => {
    if (ref.current !== null) {
      setNotice('Your session has ended. Sign in again to continue.');
    }
    setSession(null);
  }, [setSession]);

  useEffect(() => {
    if (session === null) {
      return undefined;
    }
    const left = session.endsAt - Date.now();
    const warning = window.setTimeout(() => { setWarn(true); }, Math.max(0, left - WARN_BEFORE_MS));
    const end = window.setTimeout(expire, Math.max(0, left));
    return () => {
      window.clearTimeout(warning);
      window.clearTimeout(end);
    };
  }, [session, expire]);

  const login = useCallback(async (username: string, password: string) => {
    const s = await requestLogin(apiBase, username, password);
    setNotice(undefined);
    setSession(s);
  }, [apiBase, setSession]);

  const signOut = useCallback(async () => {
    const s = ref.current;
    setSession(null);
    setNotice('You have signed out.');
    if (s === null) {
      return;
    }
    try {
      await fetch(adminUrl(apiBase, 'auth/logout'), {
        method: 'POST', headers: { authorization: `Bearer ${s.token}` },
        credentials: 'omit', cache: 'no-store', redirect: 'error',
      });
    } catch {
      // Unreachable API: the token is already gone from memory and the session ends at its expiry.
    }
  }, [apiBase, setSession]);

  const token = useCallback(() => ref.current?.token, []);
  const auth = useMemo<Auth>(() => ({ token, signOut, expire }), [token, signOut, expire]);
  const local = useMemo<LocalLogin>(() => ({ login, notice }), [login, notice]);

  return (
    <AuthContext.Provider value={auth}>
      <LocalLoginContext.Provider value={local}>
        {session === null ? props.signedOut : (
          <>
            {warn && (
              <p className="alert alert-warn session-warning" role="status">
                Your session ends at {clock(session.endsAt)}. Sign in again afterwards to continue; unsaved form
                input will be lost.
              </p>
            )}
            {props.children}
          </>
        )}
      </LocalLoginContext.Provider>
    </AuthContext.Provider>
  );
}
