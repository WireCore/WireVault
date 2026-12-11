import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	ADMIN,
	GUEST,
	MASTER_PASSWORD,
	authTimes,
	freshTotp,
	readCodesAndContinue,
	setMasterPassword,
	shot,
	submitCredentials,
	test,
	unlock,
	watchCsp,
} from './helpers';

// Two-factor sign-in end to end. The passkey flow (Chromium only, virtual
// authenticator) is in account.spec.ts.
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let context: BrowserContext;
let page: Page;
let secret = '';
let backupCodes: string[] = [];
let inviteLink = '';
let guestContext: BrowserContext;
let guest: Page;
const csp: string[] = [];

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	authTimes.push(Date.now(), Date.now());
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	context = await browser.newContext();
	page = await context.newPage();
	await watchCsp(page, csp);
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(() => context.close());

// Turns TOTP on in the settings section that is on screen; returns the secret
// and the backup codes.
async function enableTotp(page: Page, loginPassword: string) {
	const section = page.getByTestId('two-factor');
	await section.getByRole('button', { name: 'Turn on', exact: true }).click();
	await section.getByLabel('Login password').fill(loginPassword);
	await section.getByRole('button', { name: 'Confirm' }).click();
	await expect(section.locator('svg[role=img]')).toBeVisible();
	await shot(page, 'two-factor-setup');
	const key = (await section.locator('code').innerText()).replace(/\s/g, '');
	await section.getByLabel('Code from your app').fill(await freshTotp(key));
	await section
		.getByRole('button', { name: 'Turn on two-factor sign-in' })
		.click();
	await expect(section.locator('ul.font-mono li')).toHaveCount(10);
	const codes = await section.locator('ul.font-mono li').allInnerTexts();
	await section.getByText('I have stored the backup codes safely').click();
	await section.getByRole('button', { name: 'Done' }).click();
	return { key, codes: codes.map((c) => c.trim()) };
}

async function signOut(page: Page) {
	const out = page
		.locator('footer')
		.getByRole('button', { name: 'Sign out' });
	if (!(await out.isVisible()))
		await page.getByRole('link', { name: 'Settings' }).click();
	await out.click();
	await expect(page).toHaveURL(/\/login$/);
}

test('admin turns on TOTP in the settings and gets 10 backup codes', async () => {
	await page.goto('/');
	await expect(page).toHaveURL(/\/setup$/);
	await submitCredentials(page, ADMIN, 'Create account');
	await setMasterPassword(page, MASTER_PASSWORD);
	await readCodesAndContinue(page);
	await page.getByRole('link', { name: 'Settings' }).click();
	const done = await enableTotp(page, 'Login-Pw!4f7Qz9Lm2Xv');
	secret = done.key;
	backupCodes = done.codes;
	expect(new Set(backupCodes).size).toBe(10);
	await expect(
		page.getByTestId('two-factor').getByText('Two-factor sign-in is on.')
	).toBeVisible();
	await signOut(page);
});

test('sign in with the authenticator code', async () => {
	await page.goto('/login');
	await submitCredentials(page, ADMIN, 'Sign in');
	await expect(page.getByTestId('totp-form')).toBeVisible();
	await shot(page, 'login-totp');
	await page.getByLabel('Code from your app').fill(await freshTotp(secret));
	await page.getByRole('button', { name: 'Verify' }).click();
	await expect(page).toHaveURL(/\/unlock$/);
	await unlock(page, MASTER_PASSWORD);
	await signOut(page);
});

test('sign in with a backup code; it works once', async ({ browser }) => {
	// 5 verify calls per minute and account: the steps stay below that.
	const signIn = async (p: Page, code: string) => {
		await p.goto('/login');
		await submitCredentials(p, ADMIN, 'Sign in');
		await p.getByRole('button', { name: 'Use a backup code' }).click();
		await p.getByLabel('Backup code for signing in').fill(code);
		await p.getByRole('button', { name: 'Verify' }).click();
	};
	await signIn(page, backupCodes[0]);
	await expect(page).toHaveURL(/\/unlock$/);
	await unlock(page, MASTER_PASSWORD);

	const other = await browser.newContext();
	const second = await other.newPage();
	await watchCsp(second, csp);
	await signIn(second, backupCodes[0]);
	await expect(
		second.getByText('This code is not valid. Please try again.')
	).toBeVisible();
	await other.close();
});

test('required 2FA: admin turns it on, a new account is led to the setup and locked out of the API until done', async ({
	browser,
}) => {
	await page.getByRole('link', { name: 'Administration' }).click();
	// The visible label takes the click, the input itself is covered.
	await page.getByText('Require two-factor sign-in for everyone').click();
	await expect(
		page.getByRole('checkbox', { name: /Require two-factor sign-in/ })
	).toBeChecked();
	await page.getByTestId('invite-form').getByRole('button').click();
	inviteLink = (
		await page.getByText(/\/register\?invite=/).innerText()
	).trim();

	guestContext = await browser.newContext();
	guest = await guestContext.newPage();
	const guestCsp: string[] = [];
	await watchCsp(guest, guestCsp);
	await guest.goto(inviteLink);
	await submitCredentials(guest, GUEST, 'Create account');
	// Right after the sign-up, before the master password.
	await expect(guest).toHaveURL(/\/two-factor-setup/);
	// A-2FA on every API route except the instance info.
	const status = (path: string) =>
		guest.evaluate(async (p) => {
			const r = await fetch(p);
			return [r.status, ((await r.json()) as { code?: string }).code];
		}, path);
	expect(await status('/api/v1/sync')).toEqual([403, 'A-2FA']);
	expect((await status('/api/v1/instance'))[0]).toBe(200);

	await enableTotp(guest, 'Login-Pw!4f7Qz9Lm2Xv');
	await guest.getByRole('button', { name: 'Continue' }).click();
	// Other gates (keys not set yet) may still apply, A-2FA is gone.
	expect((await status('/api/v1/sync'))[1]).not.toBe('A-2FA');
	await setMasterPassword(guest, MASTER_PASSWORD);
	await readCodesAndContinue(guest);
	expect(guestCsp).toEqual([]);
});

test('admin resets the 2FA of the account; its sessions end', async () => {
	// Reload the list: the guest turned TOTP on after the admin loaded it.
	await page.getByRole('button', { name: 'Back' }).click();
	await page.getByRole('link', { name: 'Administration' }).click();
	const guestRow = page.getByRole('row', { name: GUEST });
	await expect(guestRow.getByTestId('two-factor')).toHaveText('Yes');
	await guestRow.getByRole('button', { name: 'Reset 2FA' }).click();
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Reset 2FA' })
		.click();
	await expect(guestRow.getByTestId('two-factor')).toHaveText('No');
	await shot(page, 'admin-2fa');
	// The admin's own row has no reset button.
	await expect(
		page.getByRole('row', { name: ADMIN }).getByRole('button', {
			name: 'Reset 2FA',
		})
	).toHaveCount(0);

	// The guest's session is gone: the next load ends on the sign-in.
	await guest.reload();
	await expect(guest).toHaveURL(/\/login$/);
	await guestContext.close();
});
