import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeApi, renderAt } from '../test-utils';
import { ChangeSetPage } from './ChangeSets';
import { ObjectPage } from './ObjectPage';
import { ObjectsPage } from './ObjectsPage';

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

const route = { key: 'routes/a', revision: 7, etag: '"7"', id: 'a', kind: 'Route', schemaVersion: 1,
  spec: { path: '/a', serviceId: 's' } };

const changeSet = { id: 'cs-1', title: 'Add a route', createdBy: 'ed', createdAt: '2026-11-21T10:00:00Z',
  updatedAt: '2026-11-21T10:00:00Z', ops: 1, etag: '"12"',
  items: [{ key: 'routes/b', action: 'PUT', baseRevision: 0, stagedBy: 'ed',
    value: { id: 'b', kind: 'Route', spec: { path: '/b', serviceId: 's' } } }] };

describe('role-aware UI', () => {
  it('hides writes from viewers (the API still enforces them)', async () => {
    fakeApi('viewer', { 'GET routes': { items: [route] }, 'GET routes/a': route });
    renderAt('/objects/routes', '/objects/:slug', <ObjectsPage />);
    expect(await screen.findByRole('link', { name: 'a' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /new route/i })).not.toBeInTheDocument();
  });

  it('shows writes to editors', async () => {
    fakeApi('editor', { 'GET routes': { items: [route] } });
    renderAt('/objects/routes', '/objects/:slug', <ObjectsPage />);
    expect(await screen.findByRole('link', { name: /new route/i })).toBeInTheDocument();
  });

  it('a viewer sees a read-only editor', async () => {
    fakeApi('viewer', { 'GET routes/a': route });
    renderAt('/objects/routes/a', '/objects/:slug/:id', <ObjectPage />);
    expect(await screen.findByText(/read only/i)).toBeInTheDocument();
    expect(await screen.findByLabelText(/^Path \*/)).toBeDisabled();
    expect(screen.queryByRole('button', { name: /stage route/i })).not.toBeInTheDocument();
  });
});

describe('object editor', () => {
  it('names a new object with a "Name" field and offers a JSON view', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    fakeApi('editor', { 'GET changesets/cs-1': { ...changeSet, items: [] } });
    const user = userEvent.setup();
    renderAt('/objects/upstreams/new', '/objects/:slug/new', <ObjectPage />);
    expect(await screen.findByLabelText(/^Name \*/)).toHaveAccessibleDescription(/cannot be changed later/);
    expect(screen.queryByLabelText(/^ID/)).not.toBeInTheDocument();
    // Every upstream field is in the form, nested ones in collapsed groups.
    expect(await screen.findByText('Circuit breaker')).toBeInTheDocument();
    expect(screen.getByText('Connection pool')).toBeInTheDocument();
    const form = screen.getByRole('button', { name: 'Form' });
    const json = screen.getByRole('button', { name: 'JSON' });
    expect(form).toHaveAttribute('aria-pressed', 'true');
    await user.click(json);
    expect(json).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Circuit breaker')).not.toBeInTheDocument();
    await user.click(form);
    expect(await screen.findByText('Circuit breaker')).toBeInTheDocument();
  });

  it('lists objects by name', async () => {
    fakeApi('viewer', { 'GET routes': { items: [route] } });
    renderAt('/objects/routes', '/objects/:slug', <ObjectsPage />);
    expect(await screen.findByRole('columnheader', { name: 'Name' })).toBeInTheDocument();
  });

  it('shows required-field errors only after an attempt to stage', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    fakeApi('editor', { 'GET changesets/cs-1': { ...changeSet, items: [] } });
    const user = userEvent.setup();
    renderAt('/objects/routes/new', '/objects/:slug/new', <ObjectPage />);
    const path = await screen.findByLabelText(/^Path \*/);
    expect(path).not.toHaveAttribute('aria-invalid');
    await user.type(await screen.findByLabelText(/^Name \*/), 'r1');
    await user.click(screen.getByRole('button', { name: /stage route/i }));
    await waitFor(() => { expect(path).toHaveAttribute('aria-invalid', 'true'); });
    expect(path).toHaveAccessibleDescription(/required/);
  });
});

describe('staging', () => {
  it('sends If-Match with the live ETag and shows server field errors inline', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    const api = fakeApi('editor', {
      'GET routes/a': route, 'GET changesets/cs-1': { ...changeSet, items: [] },
      'PUT routes/a': { status: 422, body: { title: 'Invalid', status: 422,
        errors: [{ path: 'routes/a.spec.path', message: 'must start with /' }] } },
    });
    const user = userEvent.setup();
    renderAt('/objects/routes/a', '/objects/:slug/:id', <ObjectPage />);
    const path = await screen.findByLabelText(/^Path \*/);
    await user.clear(path);
    await user.type(path, 'nope');
    await user.click(screen.getByRole('button', { name: /stage route/i }));
    await waitFor(() => { expect(path).toHaveAccessibleDescription(/must start with \//); });
    const put = api.calls.find((c) => c.method === 'PUT');
    expect(put?.headers.get('if-match')).toBe('"7"');
    expect(put?.query.get('changeset')).toBe('cs-1');
    expect(put?.body).toEqual({ spec: { path: 'nope', serviceId: 's' } });
  });
});

describe('revoking a token', () => {
  const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const token = `${b64url('{"alg":"RS256"}')}.${b64url(JSON.stringify(
    { jti: 'tok-1', iss: 'https://idp.example', exp: Date.parse('2099-01-01T00:00:00Z') / 1000 }))}.c2ln`;

  it('derives the ID and spec from a pasted JWT and never sends the token', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    const api = fakeApi('editor', { 'GET changesets/cs-1': { ...changeSet, items: [] } });
    const user = userEvent.setup();
    renderAt('/objects/revoked-tokens/new', '/objects/:slug/new', <ObjectPage />);
    const input = await screen.findByLabelText(/^JWT \*/);
    expect(screen.queryByLabelText(/^ID \*/)).not.toBeInTheDocument();
    await user.click(input);
    await user.paste(token);
    const id = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))),
      (b) => b.toString(16).padStart(2, '0')).join('');
    expect(await screen.findByText(id)).toBeInTheDocument();
    expect(screen.getByText('tok-1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /stage revoked token/i }));
    await waitFor(() => { expect(api.calls.some((c) => c.method === 'PUT')).toBe(true); });
    const put = api.calls.find((c) => c.method === 'PUT');
    expect(put?.path).toBe(`policies/revoked-tokens/${id}`);
    expect(put?.body).toEqual({ spec: { jti: 'tok-1', issuer: 'https://idp.example', expiresAt: '2099-01-01T00:00:00Z' } });
    expect(JSON.stringify(api.calls)).not.toContain(token);
  });

  it('explains why a token without jti cannot be revoked', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    fakeApi('editor', { 'GET changesets/cs-1': { ...changeSet, items: [] } });
    const user = userEvent.setup();
    renderAt('/objects/revoked-tokens/new', '/objects/:slug/new', <ObjectPage />);
    const input = await screen.findByLabelText(/^JWT \*/);
    await user.click(input);
    await user.paste(`${b64url('{}')}.${b64url('{"exp":1}')}.c2ln`);
    expect(input).toHaveAccessibleDescription(/no jti claim/);
  });
});

describe('publishing', () => {
  it('always shows the diff and needs explicit confirmation', async () => {
    const api = fakeApi('publisher', {
      'GET changesets/cs-1': changeSet,
      'GET changesets/cs-1/diff': { items: [{ key: 'routes/b', action: 'PUT', baseRevision: 0, liveRevision: 0,
        stale: false, before: null, after: { id: 'b', spec: { path: '/b' } } }] },
      'POST changesets/cs-1/publish': { seq: 3, revision: 99, changeSetId: 'cs-1' },
    });
    const user = userEvent.setup();
    renderAt('/changesets/cs-1', '/changesets/:id', <ChangeSetPage />);
    await user.click(await screen.findByRole('button', { name: /review and publish/i }));
    const dialog = await screen.findByRole('dialog', { name: /publish change set/i });
    expect(await within(dialog).findByText(/1 added|added/)).toBeInTheDocument();
    const publish = within(dialog).getByRole('button', { name: 'Publish' });
    expect(publish).toBeDisabled();
    await user.click(within(dialog).getByLabelText(/i have reviewed these 1 changes/i));
    await user.click(publish);
    await screen.findByText('elsewhere');
    const post = api.calls.find((c) => c.method === 'POST' && c.path.endsWith('/publish'));
    expect(post?.headers.get('if-match')).toBe('"12"');
  });

  it('editors cannot publish', async () => {
    fakeApi('editor', { 'GET changesets/cs-1': changeSet, 'GET changesets/cs-1/diff': { items: [] } });
    renderAt('/changesets/cs-1', '/changesets/:id', <ChangeSetPage />);
    expect(await screen.findByRole('button', { name: /validate/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /publish/i })).not.toBeInTheDocument();
  });
});

describe('credentials', () => {
  it('shows a generated API key once and forgets it when closed', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    const consumer = { ...route, key: 'consumers/acme', id: 'acme', kind: 'Consumer', spec: { username: 'acme' } };
    fakeApi('editor', {
      'GET consumers/acme': consumer, 'GET changesets/cs-1': { ...changeSet, items: [] },
      'GET consumers/acme/credentials': { items: [] },
      'POST consumers/acme/credentials': { status: 201, body: { changeSet: { id: 'cs-1', etag: '"13"', ops: 1 },
        op: { key: 'credentials/acme/key-1', action: 'PUT', baseRevision: 0 }, id: 'key-1', keyId: 'abcd',
        apiKey: 'abcd.s3cr3t-value', note: 'store it now' } },
    });
    const user = userEvent.setup();
    renderAt('/objects/consumers/acme', '/objects/:slug/:id', <ObjectPage />);
    await user.click(await screen.findByRole('button', { name: /generate api key/i }));
    const dialog = await screen.findByRole('dialog', { name: /new api key/i });
    expect(within(dialog).getByLabelText(/api key for acme/i)).toHaveValue('abcd.s3cr3t-value');
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => { expect(screen.queryByDisplayValue('abcd.s3cr3t-value')).not.toBeInTheDocument(); });
    expect(document.body.innerHTML).not.toContain('s3cr3t');
  });
});

describe('change sets and plugin pickers', () => {
  const plugins = { items: [
    { name: 'authz', version: '1', priority: 1, authenticates: false, title: 'Authorization', description: '', phases: [] },
    { name: 'cors', version: '1', priority: 2, authenticates: false, title: 'CORS', description: '', phases: [] },
  ] };

  it('creating a change set keeps the editor on the current page', async () => {
    const api = fakeApi('editor', {
      'GET routes/a': route,
      'POST changesets': { status: 201, body: { ...changeSet, id: 'cs-new', items: [] } },
      'GET changesets/cs-new': { ...changeSet, id: 'cs-new', items: [] },
    });
    const user = userEvent.setup();
    renderAt('/objects/routes/a', '/objects/:slug/:id', <ObjectPage />);
    await user.click(await screen.findByRole('button', { name: 'New change set' }));
    const dialog = await screen.findByRole('dialog', { name: 'New change set' });
    await user.type(within(dialog).getByLabelText(/title/i), 'Tighten CORS');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => { expect(window.sessionStorage.getItem('apigw.activeChangeSet')).toBe('cs-new'); });
    expect(api.calls.some((c) => c.method === 'POST' && c.path === 'changesets')).toBe(true);
    expect(screen.queryByText('elsewhere')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Path \*/)).toHaveValue('/a');
  });

  it('labels route plugin options with the plugin name only', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    fakeApi('editor', {
      'GET routes/a': { ...route, spec: { ...route.spec, plugins: [{ name: 'authz' }] } },
      'GET changesets/cs-1': { ...changeSet, items: [] }, 'GET plugins': plugins,
      'GET plugin-configs': { items: [] },
    });
    renderAt('/objects/routes/a', '/objects/:slug/:id', <ObjectPage />);
    const select = await screen.findByLabelText(/^Plugin 1 name/);
    await waitFor(() => { expect(within(select).getByRole('option', { name: 'cors' })).toBeInTheDocument(); });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['authz', 'cors']);
  });

  it('a new global plugin is chosen from a dropdown of unconfigured plugins', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    fakeApi('editor', {
      'GET changesets/cs-1': { ...changeSet, items: [] }, 'GET plugins': plugins,
      'GET global-plugins': { items: [{ ...route, key: 'global-plugins/cors', id: 'cors', kind: 'GlobalPlugin',
        spec: {} }] },
    });
    renderAt('/objects/global-plugins/new', '/objects/:slug/new', <ObjectPage />);
    const select = await screen.findByRole('combobox', { name: /^Plugin/ });
    await waitFor(() => { expect(within(select).getByRole('option', { name: 'authz' })).toBeInTheDocument(); });
    expect(within(select).queryByRole('option', { name: 'cors' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /ID/ })).not.toBeInTheDocument();
  });
});
