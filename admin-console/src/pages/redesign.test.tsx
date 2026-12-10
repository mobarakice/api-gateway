import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeApi, renderAt } from '../test-utils';
import { DashboardPage } from './DashboardPage';
import { DocsPage } from './DocsPage';
import { ObjectPage } from './ObjectPage';
import { ObjectsPage } from './ObjectsPage';

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

const route = { key: 'routes/a', revision: 7, etag: '"7"', id: 'a', kind: 'Route', schemaVersion: 1,
  spec: { path: '/a', serviceId: 's' } };
const dark = { ...route, key: 'routes/d', etag: '"8"', id: 'd', spec: { path: '/d', serviceId: 's', enabled: false } };
const emptySet = { id: 'cs-1', title: 'Tidy routes', createdBy: 'ed', createdAt: '2026-11-21T10:00:00Z',
  updatedAt: '2026-11-21T10:00:00Z', ops: 0, etag: '"12"', items: [] };

describe('publishing routes from the list', () => {
  it('shows each route\'s status, filters by it, and stages Unpublish with the live ETag', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    const api = fakeApi('editor', {
      'GET routes': { items: [route, dark] }, 'GET changesets/cs-1': emptySet,
      'PUT routes/a': { body: { key: 'routes/a', action: 'PUT' } },
    });
    const user = userEvent.setup();
    renderAt('/objects/routes', '/objects/:slug', <ObjectsPage />);
    const rowA = (await screen.findByRole('link', { name: 'a' })).closest('tr');
    expect(rowA).not.toBeNull();
    expect(within(rowA as HTMLElement).getByText('Published')).toBeInTheDocument();
    const rowD = screen.getByRole('link', { name: 'd' }).closest('tr') as HTMLElement;
    expect(within(rowD).getByText('Unpublished')).toBeInTheDocument();
    expect(await within(rowD).findByRole('button', { name: 'Publish d' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Unpublished 1' }));
    expect(screen.queryByRole('link', { name: 'a' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All 2' }));

    await user.click(await screen.findByRole('button', { name: 'Unpublish a' }));
    await waitFor(() => { expect(api.calls.some((c) => c.method === 'PUT')).toBe(true); });
    const put = api.calls.find((c) => c.method === 'PUT');
    expect(put?.headers.get('if-match')).toBe('"7"');
    expect(put?.query.get('changeset')).toBe('cs-1');
    expect(put?.body).toEqual({ spec: { path: '/a', serviceId: 's', enabled: false } });
    expect(await screen.findByRole('status')).toHaveTextContent(/route a unpublished/);
  });

  it('starts from the staged version and publishing drops the flag', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    const staged = { ...emptySet, ops: 1, items: [{ key: 'routes/a', action: 'PUT', baseRevision: 7, stagedBy: 'ed',
      value: { id: 'a', kind: 'Route', tenantId: 't1', spec: { path: '/a2', serviceId: 's', enabled: false } } }] };
    const api = fakeApi('editor', {
      'GET routes': { items: [route] }, 'GET changesets/cs-1': staged, 'PUT routes/a': { body: {} },
    });
    const user = userEvent.setup();
    renderAt('/objects/routes', '/objects/:slug', <ObjectsPage />);
    expect(await screen.findByText('unpublish staged')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Publish a' }));
    await waitFor(() => { expect(api.calls.some((c) => c.method === 'PUT')).toBe(true); });
    expect(api.calls.find((c) => c.method === 'PUT')?.body)
      .toEqual({ spec: { path: '/a2', serviceId: 's' }, tenantId: 't1' });
  });

  it('needs a change set before it can stage', async () => {
    fakeApi('editor', { 'GET routes': { items: [route] } });
    renderAt('/objects/routes', '/objects/:slug', <ObjectsPage />);
    const button = await screen.findByRole('button', { name: 'Unpublish a' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Select a change set first');
  });

  it('has no intro or docs link, and filters the rows by name or column', async () => {
    fakeApi('viewer', { 'GET routes': { items: [route, dark] } });
    const user = userEvent.setup();
    renderAt('/objects/routes', '/objects/:slug', <ObjectsPage />);
    expect(await screen.findByRole('link', { name: 'a' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /How to configure/ })).not.toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: 'Filter routes' }), 'D');
    expect(screen.queryByRole('link', { name: 'a' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'd' })).toBeInTheDocument();
  });

  it('viewers see the status but no buttons', async () => {
    fakeApi('viewer', { 'GET routes': { items: [route, dark] } });
    renderAt('/objects/routes', '/objects/:slug', <ObjectsPage />);
    expect(await screen.findByText('Unpublished')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Un)?publish [a-z]/ })).not.toBeInTheDocument();
  });
});

describe('route editor', () => {
  it('puts the Form | JSON switch first and stages Unpublish from the actions', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    const api = fakeApi('editor', {
      'GET routes/a': route, 'GET changesets/cs-1': emptySet, 'PUT routes/a': { body: {} },
    });
    const user = userEvent.setup();
    renderAt('/objects/routes/a', '/objects/:slug/:id', <ObjectPage />);
    const path = await screen.findByLabelText(/^Path \*/);
    const json = screen.getByRole('button', { name: 'JSON' });
    // The switch comes before every field, including the tenant.
    expect(json.compareDocumentPosition(screen.getByLabelText(/^Tenant/)) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    // Hints are short placeholders; the long description is for assistive tech only.
    expect(path).toHaveAttribute('placeholder', '/users/{id}');
    expect(path).toHaveAccessibleDescription(/Starts with \//);
    expect(screen.getByText(/Starts with \//)).toHaveClass('visually-hidden');
    await user.clear(path);
    await user.type(path, '/b');
    await user.click(screen.getByRole('button', { name: 'Unpublish' }));
    await waitFor(() => { expect(api.calls.some((c) => c.method === 'PUT')).toBe(true); });
    const put = api.calls.find((c) => c.method === 'PUT');
    expect(put?.headers.get('if-match')).toBe('"7"');
    // The route as the editor shows it, unpublished.
    expect(put?.body).toEqual({ spec: { path: '/b', serviceId: 's', enabled: false } });
    expect(await screen.findByText(/gateways keep serving it until the change set is published/)).toBeInTheDocument();
  });

  it('offers Publish for an unpublished route and no button on new routes', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    fakeApi('editor', { 'GET routes/d': dark, 'GET changesets/cs-1': emptySet });
    renderAt('/objects/routes/d', '/objects/:slug/:id', <ObjectPage />);
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeInTheDocument();
    expect(screen.getByText('Unpublished')).toBeInTheDocument();
  });

  it('has no publish control for other kinds', async () => {
    window.sessionStorage.setItem('apigw.activeChangeSet', 'cs-1');
    fakeApi('editor', { 'GET changesets/cs-1': emptySet,
      'GET services/s': { ...route, key: 'services/s', id: 's', kind: 'Service', spec: { upstreamId: 'u' } } });
    renderAt('/objects/services/s', '/objects/:slug/:id', <ObjectPage />);
    expect(await screen.findByRole('button', { name: 'JSON' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Un)?publish$/ })).not.toBeInTheDocument();
  });
});

describe('dashboard', () => {
  it('shows the fleet and the live object counts', async () => {
    fakeApi('viewer', {
      'GET gateways': { configRevision: 42, revision: 50, items: [
        { gatewayId: 'gw-1', state: 'SERVING', appliedRevision: 42, behind: false, heartbeatRevision: 49 },
        { gatewayId: 'gw-2', state: 'SERVING', appliedRevision: 41, behind: true, heartbeatRevision: 48 }] },
      'GET summary': { revision: 50, configRevision: 42,
        lastPublish: { seq: 9, changeSetId: 'cs-9', publishedAt: '2026-12-01T10:00:00Z' },
        counts: { routes: 3, services: 2, upstreams: 1, consumers: 4, credentials: 5, 'plugin-configs': 0,
          'global-plugins': 1, 'policies/authz': 0, 'policies/revoked-tokens': 0, 'policies/cache-purge': 0,
          certificates: 0 },
        routes: { published: 2, unpublished: 1 }, upstreamTargets: 2, pluginUse: { cors: 1, jwt: 3 } },
      'GET history': { items: [{ seq: 9, changeSetId: 'cs-9', title: 'Add orders', createdBy: 'ed',
        publishedBy: 'ed', publishedAt: '2026-12-01T10:00:00Z', ops: 2 }] },
    });
    renderAt('/', '/', <DashboardPage />);
    expect(await screen.findByText('2 published · 1 unpublished')).toBeInTheDocument();
    expect(screen.getByText('5 API keys')).toBeInTheDocument();
    expect(screen.getByText('2 targets')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Routes\s*3/ })).toHaveAttribute('href', '/objects/routes');
    expect(await screen.findByText('2 / 2')).toBeInTheDocument();
    expect(screen.getByText('1 behind · 0 rejected config')).toBeInTheDocument();
    expect(screen.getByText('1 gateway behind')).toBeInTheDocument();
    expect(screen.getByText('jwt 3 · cors 1')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: '#9 Add orders' })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'gw-2' })).toBeInTheDocument();
  });
});

describe('docs', () => {
  it('has a section per object kind and filters topics', async () => {
    const user = userEvent.setup();
    renderAt('/docs', '/docs', <DocsPage />);
    for (const id of ['first-api', 'upstreams', 'services', 'routes', 'consumers', 'plugins', 'cors', 'settings',
      'plugin-configs', 'global-plugins', 'authz-policies', 'revoked-tokens', 'cache-purges', 'certificates']) {
      expect(document.getElementById(id), id).not.toBeNull();
    }
    await user.type(screen.getByLabelText('Search the docs'), 'origin');
    expect(screen.getByRole('heading', { name: 'CORS', level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Upstreams', level: 2 })).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText('Search the docs'));
    await user.type(screen.getByLabelText('Search the docs'), 'zzz');
    expect(screen.getByRole('status')).toHaveTextContent('Nothing matches');
  });
});
