import { expect, test, type Page } from '@playwright/test';
import { authMode, expectAccessible, newChangeSet, signIn, untilGateways, type Session } from './support';

// One run = one set of uniquely named objects, created by an editor, published by a publisher,
// checked on both gateways, then rolled back. Runs against the Compose stack, no mocks.
test.describe.configure({ mode: 'serial' });
// The flows navigate with full page loads, which re-authenticate silently through the IdP session.
// With local sign-in a reload asks for the password again (tokens are memory-only): see local-login.spec.ts.
test.beforeAll(async () => {
  test.skip(await authMode() !== 'oidc', 'needs the OIDC stack (compose.yml without compose.local-auth.yml)');
});

const run = Date.now().toString(36);
const ids = { upstream: `e2e-up-${run}`, service: `e2e-svc-${run}`, consumer: `e2e-c-${run}`, route: `e2e-${run}` };
const ALLOW = '10.250.0.0/24';
let changeSetId = '';
let apiKey = '';
let publishedSeq = 0;
const sessions: Session[] = [];

async function session(browser: Parameters<typeof signIn>[0], role: Parameters<typeof signIn>[1]) {
  const s = await signIn(browser, role);
  sessions.push(s);
  return s;
}

async function stageNew(page: Page, slug: string, id: string, fill: () => Promise<void>, noun: string) {
  await page.goto(`/objects/${slug}/new`);
  await page.getByLabel(/^Name \*/).fill(id);
  await fill();
  await page.getByRole('button', { name: `Stage ${noun}` }).click();
  await page.waitForURL(`**/objects/${slug}/${id}`);
  await expect(page.getByText(/already stages a change to this object/)).toBeVisible();
}

test.afterAll(async () => {
  for (const s of sessions) {
    await s.context.close();
  }
});

test('console is served with a strict CSP and no inline script', async ({ request }) => {
  const r = await request.get('/objects/routes');
  expect(r.status()).toBe(200);
  const csp = r.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("style-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("require-trusted-types-for 'script'");
  expect(csp).not.toContain('unsafe-inline');
  expect(csp).not.toContain('unsafe-eval');
  const html = await r.text();
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
  expect(html).not.toMatch(/\sstyle=/);
});

test('admin allows the stack network for upstreams (settings)', async ({ browser }) => {
  const { page } = await session(browser, 'admin');
  await page.goto('/settings');
  const cidrs = page.getByLabel('Upstream allow CIDRs');
  await expect(cidrs).toBeVisible();
  await expectAccessible(page, 'settings');
  if ((await cidrs.inputValue()).includes(ALLOW)) {
    return;
  }
  await newChangeSet(page, `e2e ${run}: allow the Compose network`);
  await page.goto('/settings');
  await page.getByLabel('Upstream allow CIDRs').fill(ALLOW);
  await page.getByRole('button', { name: 'Stage settings' }).click();
  await page.getByRole('link', { name: 'Review the change set' }).click();
  await page.getByRole('button', { name: 'Review and publish…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Publish change set' });
  await dialog.getByLabel(/I have reviewed these 1 changes/).check();
  await dialog.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText(/Published as #\d+/)).toBeVisible();
});

test('editor stages an upstream, service, consumer with an API key, and a route with schema-driven plugins', async ({ browser }) => {
  const { page } = await session(browser, 'editor');
  await expect(page.locator('.who .badge')).toHaveText('editor');
  await expectAccessible(page, 'dashboard (landing page)');
  changeSetId = await newChangeSet(page, `e2e ${run}: echo route`);

  await stageNew(page, 'upstreams', ids.upstream, async () => {
    await page.getByRole('button', { name: 'Add target' }).click();
    await page.getByLabel(/^Target 1 host/).fill('echo');
    await page.getByLabel(/^Target 1 port/).fill('8080');
    // Fields beyond the basics are in the form too, in collapsed groups; presence groups switch on.
    await page.getByText('Circuit breaker', { exact: true }).click();
    await page.getByLabel('Enable circuit breaker').check();
    await page.getByLabel(/^Min calls/).fill('50');
    await page.getByText('Health checks', { exact: true }).click();
    await page.getByText('Active health check', { exact: true }).click();
    await page.getByLabel('Enable active health check').check();
    await expect(page.getByLabel(/^Interval \(ms\)/)).toHaveAccessibleDescription(/Default: 5000\. Range: 500–300000/);
    await expectAccessible(page, 'upstream editor with groups open');
  }, 'upstream');

  await stageNew(page, 'services', ids.service, async () => {
    await page.getByLabel(/^Upstream \*/).fill(ids.upstream);
  }, 'service');

  await stageNew(page, 'consumers', ids.consumer, async () => {
    await page.getByLabel('Username').fill(`e2e ${run}`);
  }, 'consumer');
  await page.getByRole('button', { name: 'Generate API key' }).click();
  const keyDialog = page.getByRole('dialog', { name: 'New API key' });
  await expect(keyDialog.getByText(/cannot be shown again/)).toBeVisible();
  apiKey = await keyDialog.getByLabel(`API key for ${ids.consumer}`).inputValue();
  expect(apiKey).toMatch(/^[0-9a-f]{16}\.\S{20,}$/);
  await keyDialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText(apiKey)).toHaveCount(0);

  await page.goto('/objects/routes/new');
  await page.getByLabel(/^Name \*/).fill(ids.route);
  await page.getByLabel(/^Path \*/).fill(`/${ids.route}`);
  await page.getByLabel(/^Service \*/).fill(ids.service);
  await page.getByRole('button', { name: 'Add plugin' }).click();
  await page.getByLabel(/^Plugin 1 name/).selectOption('key-auth');
  await page.getByRole('button', { name: 'Add plugin' }).click();
  await page.getByLabel(/^Plugin 2 name/).selectOption('rate-limit');
  const rl = page.getByRole('group', { name: 'Plugin 2 configuration' });
  const limit = rl.getByLabel(/^limit/);
  await limit.fill('0');
  // Client-side validation mirrors the schema (minimum 1); the server stays authoritative.
  await expect(limit).toHaveAttribute('aria-invalid', 'true');
  await limit.fill('1000');
  await expect(limit).not.toHaveAttribute('aria-invalid', 'true');
  await rl.getByLabel(/^key/).fill('consumer');
  await expectAccessible(page, 'route editor with plugin forms');
  await page.getByRole('button', { name: 'Stage route' }).click();
  await page.waitForURL(`**/objects/routes/${ids.route}`);

  await page.goto(`/changesets/${changeSetId}`);
  await expect(page.getByRole('row')).toHaveCount(6);
  await page.getByRole('button', { name: 'Validate' }).click();
  await expect(page.getByText('Valid: the gateway compiler accepts the result.')).toBeVisible();
  await expect(page.getByRole('button', { name: /publish/i })).toHaveCount(0);
  await expectAccessible(page, 'change set');
  // The diff never shows the stored key hash.
  await expect(page.getByText('sha256$')).toHaveCount(0);
});

test('viewer sees everything read-only', async ({ browser }) => {
  const { page } = await session(browser, 'viewer');
  await page.goto('/objects/routes');
  await expect(page.getByRole('heading', { name: 'Routes' })).toBeVisible();
  await expect(page.getByRole('link', { name: /new route/i })).toHaveCount(0);
  await page.goto(`/changesets/${changeSetId}`);
  await expect(page.getByRole('heading', { name: `e2e ${run}: echo route` })).toBeVisible();
  await expect(page.getByRole('button', { name: /validate|publish|discard|unstage/i })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Audit' })).toHaveCount(0);
});

test('a server field error from staging is shown on the field', async ({ browser }) => {
  const { page } = await session(browser, 'editor');
  await page.goto(`/changesets/${changeSetId}`);
  await page.getByRole('button', { name: 'Stage edits into this change set' }).click();
  await page.goto('/objects/routes/new');
  await page.getByLabel(/^Name \*/).fill(`bad-${run}`);
  await page.getByLabel(/^Path \*/).fill('/bad');
  await page.getByLabel(/^Service \*/).fill(ids.service);
  await page.getByRole('button', { name: 'JSON' }).click();
  const editor = page.getByRole('textbox', { name: 'Route JSON' });
  await expect(editor).toContainText(`"serviceId": "${ids.service}"`);
  // The JSON view holds the whole object: name and spec (and tenant).
  await expect(editor).toContainText(`"id": "bad-${run}"`);
  await editor.fill(`{"id": "bad-${run}", "spec": {"path": "/bad", "serviceId": "${ids.service}", "bogus": true}}`);
  await page.getByRole('button', { name: 'Stage route' }).click();
  // The control plane names the field; the console shows it on the editor and on the text.
  await expect(editor).toHaveAttribute('aria-invalid', 'true');
  await expect(editor).toHaveAccessibleDescription(/spec\.bogus: unknown field/);
  await expect(page.locator('.cm-lintRange-error', { hasText: '"bogus"' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'to fix' })).toBeVisible();
  await expectAccessible(page, 'route editor with errors');
  // Nothing was staged.
  await page.goto(`/changesets/${changeSetId}`);
  await expect(page.getByRole('row')).toHaveCount(6);
});

test('the JSON view suggests every field with its default, and values', async ({ browser }) => {
  const { page } = await session(browser, 'editor');
  await page.goto(`/changesets/${changeSetId}`);
  await page.getByRole('button', { name: 'Stage edits into this change set' }).click();
  await page.goto('/objects/routes/new');
  await page.getByRole('button', { name: 'JSON' }).click();
  const editor = page.getByRole('textbox', { name: 'Route JSON' });
  await editor.fill('{\n  \n}');
  await editor.press('ArrowUp');
  await editor.press('End');
  await editor.press('Control+Space');
  const list = page.getByRole('listbox');
  // At the top level: the object's name, tenant and spec.
  await expect(list.getByRole('option', { name: /^spec.*required/ })).toBeVisible();
  await expect(list.getByRole('option', { name: /^tenantId/ })).toBeVisible();
  await editor.press('Escape');
  await editor.fill('{\n  "spec": {\n    \n  }\n}');
  await editor.press('ArrowUp');
  await editor.press('ArrowUp');
  await editor.press('End');
  await editor.press('Control+Space');
  await expect(list.getByRole('option', { name: /^path.*required/ })).toBeVisible();
  await expect(list.getByRole('option', { name: /^match.*default: "prefix"/ })).toBeVisible();
  await expectAccessible(page, 'JSON editor with suggestions');
  await editor.pressSequentially('"time');
  await expect(list.getByRole('option', { name: /^timeouts/ })).toBeVisible();
  await page.waitForTimeout(100);
  await editor.press('Enter');
  await expect(editor).toContainText('"timeouts": {}');
  await editor.press('Control+Space');
  await expect(list.getByRole('option', { name: /^connectMs.*default: 2000/ })).toBeVisible();
  await editor.press('Escape');
  // A wrong value is marked on the text before anything is sent.
  await editor.fill('{"spec": {"path": "/x", "serviceId": "s", "match": "fuzzy"}}');
  await expect(page.locator('.cm-lintRange-error', { hasText: '"match"' })).toBeVisible();
  await expect(editor).toHaveAccessibleDescription(/spec\.match: /);
  // Tab leaves the editor (no keyboard trap).
  await editor.press('Tab');
  await expect(editor).not.toBeFocused();
});

test('publisher reviews the diff, confirms, and every gateway serves the change within 2 s', async ({ browser }) => {
  const { page } = await session(browser, 'publisher');
  await page.goto(`/changesets/${changeSetId}`);
  await page.getByRole('button', { name: 'Review and publish…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Publish change set' });
  await expect(dialog.getByRole('heading', { name: new RegExp(`routes/${ids.route}`) })).toBeVisible();
  await expectAccessible(page, 'publish dialog');
  const publish = dialog.getByRole('button', { name: 'Publish' });
  await expect(publish).toBeDisabled();
  await dialog.getByLabel(/I have reviewed these 5 changes/).check();
  const t0 = Date.now();
  await publish.click();
  await expect(page.getByText(/Published as #\d+/)).toBeVisible();
  publishedSeq = Number(/\/history\/(\d+)/.exec(page.url())?.[1]);
  await untilGateways(`/${ids.route}`, 401);
  await untilGateways(`/${ids.route}`, 200, { 'x-api-key': apiKey });
  const ms = Date.now() - t0;
  console.log(`E2E-PROPAGATION publish-click-to-all-gateways-ms=${ms}`);
  expect(ms).toBeLessThanOrEqual(2_000);
  await page.goto('/');
  await expect(page.getByText(/^All gateways on revision \d+$/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('link', { name: /^Routes\s*\d+/ })).toBeVisible();
  await expectAccessible(page, 'dashboard');
});

async function publishActive(page: Page, cs: string, changes: number) {
  await page.goto(`/changesets/${cs}`);
  await page.getByRole('button', { name: 'Review and publish…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Publish change set' });
  await dialog.getByLabel(new RegExp(`I have reviewed these ${changes} change`)).check();
  await dialog.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText(/Published as #\d+/)).toBeVisible();
}

test('a route is unpublished and published again; gateways follow each publish', async ({ browser }) => {
  const { page } = await session(browser, 'publisher');
  const dark = `e2e-dark-${run}`;
  let cs = await newChangeSet(page, `e2e ${run}: second route`);
  await stageNew(page, 'routes', dark, async () => {
    await page.getByLabel(/^Path \*/).fill(`/${dark}`);
    await page.getByLabel(/^Service \*/).fill(ids.service);
  }, 'route');
  await publishActive(page, cs, 1);
  await untilGateways(`/${dark}`, 200);

  // Unpublish from the list: staged like any edit, live only after the change set is published.
  await page.goto('/objects/routes');
  cs = await newChangeSet(page, `e2e ${run}: unpublish`);
  await page.getByRole('button', { name: `Unpublish ${dark}` }).click();
  await expect(page.getByRole('status')).toContainText(`route ${dark} unpublished`);
  await expectAccessible(page, 'routes list with publish state');
  await untilGateways(`/${dark}`, 200);
  await publishActive(page, cs, 1);
  // No longer served: 404, or whatever a broader route on the stack answers.
  await untilGateways(`/${dark}`, (s) => s !== 200);
  await page.goto('/objects/routes');
  await page.getByRole('button', { name: /^Unpublished \d+$/ }).click();
  await expect(page.getByRole('link', { name: dark })).toBeVisible();

  // Publish it again from its own page.
  await page.goto(`/objects/routes/${dark}`);
  cs = await newChangeSet(page, `e2e ${run}: publish again`);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText(`Staged: route ${dark} published`)).toBeVisible();
  await expectAccessible(page, 'route editor after publish');
  await publishActive(page, cs, 1);
  await untilGateways(`/${dark}`, 200);

  // Leave only the main run's objects for the rollback test.
  await page.goto(`/objects/routes/${dark}`);
  cs = await newChangeSet(page, `e2e ${run}: remove second route`);
  await page.getByRole('button', { name: 'Stage deletion' }).click();
  await page.getByRole('dialog', { name: `Delete route ${dark}?` }).getByRole('button', { name: 'Stage deletion' }).click();
  await publishActive(page, cs, 1);
  await untilGateways(`/${dark}`, (s) => s !== 200);
});

test('docs have one page per topic, linked from the pages, and are accessible', async ({ browser }) => {
  const { page } = await session(browser, 'viewer');
  await page.goto('/objects/upstreams');
  // Pages carry no how-to text; each has a short link to its docs page.
  await expect(page.getByRole('link', { name: /How to configure/ })).toHaveCount(0);
  await page.getByRole('link', { name: 'Docs: Upstreams' }).click();
  await expect(page).toHaveURL(/\/docs\/upstreams$/);
  await expect(page.getByRole('heading', { name: 'Upstreams', level: 1 })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Settings of Upstreams', exact: true })).toBeVisible();
  await expectAccessible(page, 'docs topic');
  // Other topics are one click away in the sidebar, and only the chosen one shows.
  await page.getByRole('navigation', { name: 'Topics' }).getByRole('link', { name: 'Routes' }).click();
  await expect(page.getByRole('heading', { name: 'Routes', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Upstreams', level: 1 })).toHaveCount(0);
  await page.getByLabel('Search the docs').fill('origin');
  await expect(page.getByRole('navigation', { name: 'Topics' }).getByRole('link', { name: 'CORS' })).toBeVisible();
  // A tutorial, the overview and a plugin from the catalog.
  await page.goto('/docs/tutorial-jwt');
  await expect(page.getByRole('heading', { name: 'Protect an API with JWT and roles', level: 1 })).toBeVisible();
  await expectAccessible(page, 'docs tutorial');
  await page.goto('/docs');
  await expectAccessible(page, 'docs overview');
  await page.goto('/plugins');
  await page.getByRole('link', { name: 'Docs: jwt' }).click();
  await expect(page.getByRole('heading', { name: 'JWT', level: 1 })).toBeVisible();
  await page.goto('/docs#routes');
  await expect(page).toHaveURL(/\/docs\/routes$/);
});

test('publisher rolls the change back and the gateways drop the route', async ({ browser }) => {
  const { page } = await session(browser, 'publisher');
  await page.goto(`/history/${publishedSeq}`);
  await page.getByRole('button', { name: 'Roll back…' }).click();
  const dialog = page.getByRole('dialog', { name: `Roll back #${publishedSeq}?` });
  await dialog.getByRole('button', { name: 'Publish rollback' }).click();
  await expect(page.getByText(/Published as #\d+/)).toBeVisible();
  await expect(page.getByText(`Rolls back #${publishedSeq}.`)).toBeVisible();
  await untilGateways(`/${ids.route}`, 404);
});

test('editor revokes a token by pasting the JWT; only its hash and claims are staged', async ({ browser }) => {
  const { page } = await session(browser, 'editor');
  await page.goto('/changesets');
  const cs = await newChangeSet(page, `e2e revoke ${run}`);
  const b64url = (s: string) => Buffer.from(s).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = `${b64url('{"alg":"RS256","typ":"JWT"}')}.${b64url(JSON.stringify(
    { jti: `e2e-jti-${run}`, iss: 'https://idp.e2e', exp }))}.${b64url('sig')}`;
  const id = (await import('node:crypto')).createHash('sha256').update(token).digest('hex');
  await page.goto('/objects/revoked-tokens/new');
  await expect(page.getByLabel(/^Name \*/)).toHaveCount(0);
  await page.getByLabel(/^JWT \*/).fill(`Bearer ${token}`);
  await expect(page.getByText(id)).toBeVisible();
  await expect(page.getByText(`e2e-jti-${run}`)).toBeVisible();
  await expectAccessible(page, 'revoke token from JWT');
  await page.getByRole('button', { name: 'Stage revoked token' }).click();
  await page.waitForURL(`**/objects/revoked-tokens/${id}`);
  await page.goto(`/changesets/${cs}`);
  await expect(page.getByRole('rowheader', { name: `policies/revoked-tokens/${id}` })).toBeVisible();
  expect(await page.content()).not.toContain(token);
  // Leave nothing behind for the next run.
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.getByRole('dialog', { name: 'Discard this change set?' }).getByRole('button', { name: 'Discard' }).click();
  await page.waitForURL(/\/changesets$/);
});

test('admin sees the audit trail and no page reported a CSP violation', async ({ browser }) => {
  const { page } = await session(browser, 'admin');
  await page.goto('/audit');
  await expect(page.getByRole('cell', { name: /rollback/ }).first()).toBeVisible();
  await expectAccessible(page, 'audit');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  for (const s of sessions) {
    expect(await s.violations()).toEqual([]);
  }
});
