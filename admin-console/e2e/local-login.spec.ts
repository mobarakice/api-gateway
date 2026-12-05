import { expect, test } from '@playwright/test';
import { authMode, expectAccessible, password } from './support';

// Local sign-in (ADR 0025) against the Compose stack started with compose.local-auth.yml:
// docker compose -f deployment/docker/compose.yml -f deployment/docker/compose.local-auth.yml up -d --build
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.skip(await authMode() !== 'local', 'needs the local-auth stack (compose.local-auth.yml)');
});

test('the sign-in form is accessible and a wrong password gets a generic error', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'API Gateway console' })).toBeVisible();
  await expectAccessible(page, 'local sign-in');
  await page.getByLabel('Username').fill('viewer');
  await page.getByLabel('Password').fill('definitely-not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong username or password.');
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expectAccessible(page, 'local sign-in with an error');
});

test('an admin signs in, the token stays in memory, a reload asks again, sign-out ends the session', async ({ page }) => {
  const logins: number[] = [];
  page.on('response', (r) => {
    if (r.url().endsWith('/admin/v1/auth/login')) {
      logins.push(r.status());
    }
  });
  await page.goto('/history');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill(password('admin'));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.who .badge')).toHaveText('admin');
  await expect(page).toHaveURL(/\/history$/);
  await expect(page.getByRole('link', { name: 'Audit' })).toBeVisible();
  await expectAccessible(page, 'history after local sign-in');
  expect(logins).toEqual([200]);
  const stored = await page.evaluate(() => {
    const values = [document.cookie];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      values.push(window.sessionStorage.getItem(window.sessionStorage.key(i) ?? '') ?? '');
    }
    return values.join('\n');
  });
  expect(stored).not.toContain('gws_');

  await page.reload();
  await expect(page.getByLabel('Password')).toBeVisible();

  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill(password('admin'));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.who .badge')).toHaveText('admin');
  const logout = page.waitForResponse((r) => r.url().endsWith('/admin/v1/auth/logout'));
  await page.getByRole('button', { name: 'Sign out' }).click();
  expect((await logout).status()).toBe(204);
  await expect(page.getByRole('status')).toHaveText('You have signed out.');
});

test('roles come from the users file', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Username').fill('viewer');
  await page.getByLabel('Password').fill(password('viewer'));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.who .badge')).toHaveText('viewer');
  await expect(page.getByRole('link', { name: 'Audit' })).toHaveCount(0);
});
