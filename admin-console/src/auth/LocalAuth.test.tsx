import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalSignIn } from '../pages/LocalSignIn';
import { useAuth } from './AuthContext';
import { LocalAuthProvider, WARN_BEFORE_MS } from './LocalAuth';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

const TOKEN = `gws_${'A'.repeat(43)}`;

interface Seen { url: string; init: RequestInit | undefined }

function api(login: () => Response) {
  const seen: Seen[] = [];
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    seen.push({ url, init });
    if (url.endsWith('/admin/v1/auth/login')) {
      return Promise.resolve(login());
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  }));
  return seen;
}

function ok(expiresIn = 3600) {
  return new Response(JSON.stringify({ token: TOKEN, tokenType: 'Bearer', expiresIn, subject: 'root', role: 'admin',
    expiresAt: '2026-12-06T11:00:00Z' }), { status: 200, headers: { 'content-type': 'application/json' } });
}

function problem(status: number, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({ title: 'x', status }), {
    status, headers: { 'content-type': 'application/problem+json', ...headers } });
}

function App() {
  const auth = useAuth();
  return (
    <main>
      <p>signed in with {auth.token()}</p>
      <button type="button" onClick={() => { void auth.signOut(); }}>Sign out</button>
      <button type="button" onClick={auth.expire}>Simulate 401</button>
    </main>
  );
}

function renderConsole() {
  return render(
    <LocalAuthProvider apiBase="https://cp.example.test" signedOut={<LocalSignIn />}>
      <App />
    </LocalAuthProvider>,
  );
}

async function signIn(user: ReturnType<typeof userEvent.setup>, password = 'correct password') {
  await user.type(screen.getByLabelText('Username'), ' root ');
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('local sign-in', () => {
  it('posts the credentials once and keeps the token in memory only', async () => {
    const seen = api(() => ok());
    const user = userEvent.setup();
    renderConsole();
    await signIn(user);
    expect(await screen.findByText(`signed in with ${TOKEN}`)).toBeInTheDocument();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('https://cp.example.test/admin/v1/auth/login');
    expect(seen[0]?.init?.method).toBe('POST');
    expect(seen[0]?.init?.credentials).toBe('omit');
    const body = seen[0]?.init?.body;
    expect(typeof body === 'string' ? JSON.parse(body) : undefined)
      .toEqual({ username: 'root', password: 'correct password' });
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const key = window.sessionStorage.key(i) ?? '';
      expect(window.sessionStorage.getItem(key) ?? '').not.toContain(TOKEN);
    }
  });

  it('shows a generic error on wrong credentials and clears the password', async () => {
    api(() => problem(401));
    const user = userEvent.setup();
    renderConsole();
    await signIn(user, 'wrong');
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password.');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Username')).toHaveValue(' root ');
  });

  it('explains a lockout with the server retry-after', async () => {
    api(() => problem(429, { 'retry-after': '45' }));
    const user = userEvent.setup();
    renderConsole();
    await signIn(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many failed sign-ins. Try again in 45 seconds.');
  });

  it('flags a console/control-plane mismatch', async () => {
    api(() => problem(404));
    const user = userEvent.setup();
    renderConsole();
    await signIn(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(/configured for an identity provider/);
  });

  it('warns five minutes before the absolute expiry and then ends the session', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api(() => ok(3600));
    const user = userEvent.setup({ advanceTimers: (ms) => { vi.advanceTimersByTime(ms); } });
    renderConsole();
    await signIn(user);
    expect(await screen.findByText(/signed in with/)).toBeInTheDocument();
    expect(screen.queryByText(/Your session ends at/)).not.toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(3600_000 - WARN_BEFORE_MS + 1000); });
    expect(screen.getByRole('status')).toHaveTextContent(/Your session ends at/);
    act(() => { vi.advanceTimersByTime(WARN_BEFORE_MS); });
    expect(screen.queryByText(/signed in with/)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Your session has ended. Sign in again to continue.');
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('a 401 from the API ends the session', async () => {
    api(() => ok());
    const user = userEvent.setup();
    renderConsole();
    await signIn(user);
    await user.click(await screen.findByRole('button', { name: 'Simulate 401' }));
    expect(screen.getByRole('status')).toHaveTextContent('Your session has ended.');
  });

  it('sign out revokes the session on the server and forgets the token', async () => {
    const seen = api(() => ok());
    const user = userEvent.setup();
    renderConsole();
    await signIn(user);
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(screen.getByRole('status')).toHaveTextContent('You have signed out.');
    await waitFor(() => { expect(seen).toHaveLength(2); });
    expect(seen[1]?.url).toBe('https://cp.example.test/admin/v1/auth/logout');
    expect(new Headers(seen[1]?.init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('refuses a response without a session token', async () => {
    api(() => new Response(JSON.stringify({ token: 'eyJ.x.y', expiresIn: 3600 }), { status: 200 }));
    const user = userEvent.setup();
    renderConsole();
    await signIn(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(/unexpected response/);
  });
});
