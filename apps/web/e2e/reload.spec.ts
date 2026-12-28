import { execFileSync } from 'node:child_process';
import { expect, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	ADMIN,
	MASTER_PASSWORD,
	quietStart,
	readCodesAndContinue,
	setMasterPassword,
	submitCredentials,
	test,
	unlock,
	vaultLoaded,
} from './helpers';

// The reload that keeps the vault open (src/lib/handover.ts). The other specs
// run without service workers, where a reload locks.
test.describe.configure({ mode: 'serial' });
test.use({ serviceWorkers: 'allow' });

let page: Page;
const locked = () =>
	expect(page.getByLabel('Master password', { exact: true })).toBeVisible();
// The service worker runs and the page has its copy of the key.
const ready = () =>
	page.evaluate(async () => {
		await navigator.serviceWorker.ready;
		await new Promise((done) => setTimeout(done, 500));
	});

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	page = await (await browser.newContext()).newPage();
	await page.goto('/');
	await submitCredentials(page, ADMIN, 'Create account');
	await setMasterPassword(page, MASTER_PASSWORD);
	await readCodesAndContinue(page);
	await vaultLoaded(page);
});
test.afterAll(() => page.context().close());

test('a reload keeps the vault open and the address, again and again', async () => {
	await ready();
	for (let i = 0; i < 5; i++) {
		await page.reload();
		await vaultLoaded(page);
		await ready();
	}
	await page.goto('/generator');
	await expect(page).toHaveURL(/\/generator$/);
	await ready();
	await page.reload();
	await expect(page.getByTestId('lock')).toBeVisible();
	await expect(page).toHaveURL(/\/generator$/);
	// Picked up once: the handover's name is gone, and the key was never stored.
	const stored = await page.evaluate(() => Object.keys(sessionStorage));
	expect(stored).not.toContain('wirevault.handover');
});

test('another tab does not open with it', async () => {
	await ready();
	const other = await page.context().newPage();
	await other.goto('/');
	await expect(
		other.getByLabel('Master password', { exact: true })
	).toBeVisible();
	await other.close();
});

test('a locked vault stays locked after a reload', async () => {
	await page.getByTestId('lock').click();
	await locked();
	await page.reload();
	await locked();
	await unlock(page, MASTER_PASSWORD);
});

test('the key is gone after ten seconds away', async () => {
	test.setTimeout(60_000);
	await ready();
	await page.goto('about:blank');
	await page.waitForTimeout(11_000);
	await page.goto('/');
	await locked();
	await unlock(page, MASTER_PASSWORD);
});

test('signing out leaves nothing behind', async () => {
	await ready();
	await page.getByTestId('account-menu').click();
	await page.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect(page).toHaveURL(/\/login$/);
	await page.reload();
	await expect(page).toHaveURL(/\/login$/);
	await submitCredentials(page, ADMIN, 'Sign in');
	await locked();
});
