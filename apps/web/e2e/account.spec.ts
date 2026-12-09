import { execFileSync } from 'node:child_process';
import { expect, test as base, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';

// Strong enough for the strength check, different from each other.
const LOGIN_PASSWORD = 'Login-Pw!4f7Qz9Lm2Xv';
const MASTER_PASSWORD = 'Master-Pw#8kT3rNw5Yb1';
const NEW_MASTER_PASSWORD = 'Fresh-Pw$6hD9sJe2Uc7';
const ADMIN = 'admin@example.test';
const GUEST = 'guest@example.test';

// Firefox rarely surfaces CSP reports as console events, so also collect the
// DOM `securitypolicyviolation` events. The binding survives navigations
// (reloads), unlike a window variable.
async function watchCsp(page: Page, sink: string[]) {
	await page.exposeFunction('__reportCsp', (v: string) => sink.push(v));
	await page.addInitScript(() =>
		document.addEventListener('securitypolicyviolation', (e) =>
			(
				window as unknown as { __reportCsp: (v: string) => void }
			).__reportCsp(`${e.violatedDirective} ${e.blockedURI}`)
		)
	);
	page.on('console', (message) => {
		if (/content[- ]security[- ]policy/i.test(message.text()))
			sink.push(message.text());
	});
}

// Every test runs with the detector and fails on any violation.
const test = base.extend<{ csp: string[] }>({
	csp: [
		async ({ page }, use) => {
			const sink: string[] = [];
			await watchCsp(page, sink);
			await use(sink);
			expect(sink).toEqual([]);
		},
		{ auto: true },
	],
});

// Full-page screenshots for the handover, Chromium only.
async function shot(page: Page, name: string) {
	if (test.info().project.name !== 'chromium') return;
	await page.screenshot({
		path: `test-results/screenshots/${name}.png`,
		fullPage: true,
	});
}

// The server limits sign-ins and sign-ups to three per ten seconds and
// address; stay at two per window, which also covers its window edges.
const authTimes: number[] = [];
async function pace() {
	const window = 10_500;
	while (authTimes.filter((t) => Date.now() - t < window).length >= 2) {
		await new Promise((r) => setTimeout(r, 250));
	}
	authTimes.push(Date.now());
}

async function submitCredentials(page: Page, email: string, button: string) {
	await pace();
	await page.getByLabel('Email').fill(email);
	await page
		.getByLabel('Login password', { exact: true })
		.fill(LOGIN_PASSWORD);
	await page.getByRole('button', { name: button, exact: true }).click();
}

async function setMasterPassword(page: Page, password: string) {
	await expect(page).toHaveURL(/\/master-password$/);
	await page.getByLabel('Master password', { exact: true }).fill(password);
	await page.getByLabel('Repeat master password').fill(password);
	await page.getByRole('button', { name: 'Set master password' }).click();
	await expect(page).toHaveURL(/\/recovery-codes$/);
}

async function readCodesAndContinue(page: Page) {
	const codes = await page.locator('ul.font-mono li').allInnerTexts();
	expect(codes.length).toBeGreaterThan(0);
	await page.getByText('I have stored the codes safely').click();
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect(page).toHaveURL(/\/$/);
	return codes;
}

async function signIn(page: Page, email: string) {
	await page.goto('/login');
	await submitCredentials(page, email, 'Sign in');
	await expect(page).toHaveURL(/\/unlock$/);
}

async function unlock(page: Page, password: string) {
	await page.getByLabel('Master password', { exact: true }).fill(password);
	await page.getByRole('button', { name: 'Unlock' }).click();
}

// The tests build on each other (one instance, one admin) and run once per
// browser against the same database, so every run starts from an empty one.
test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

let recoveryCodes: string[] = [];

test.beforeAll(() => {
	assertE2eDatabase();
	// The other browser's worker may have signed in just before this one starts.
	authTimes.push(Date.now(), Date.now());
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
});

test('first account becomes admin, sets a master password, saves recovery codes and unlocks', async ({
	page,
}) => {
	await page.goto('/');
	await expect(page).toHaveURL(/\/setup$/);
	await shot(page, 'setup');
	await submitCredentials(page, ADMIN, 'Create account');

	await expect(page).toHaveURL(/\/master-password$/);
	await shot(page, 'master-password');
	await setMasterPassword(page, MASTER_PASSWORD);
	await shot(page, 'recovery-codes');
	recoveryCodes = await readCodesAndContinue(page);

	await expect(page.getByText(`Signed in as ${ADMIN}`)).toBeVisible();
	await expect(
		page.getByRole('link', { name: 'Administration' })
	).toBeVisible();
	await shot(page, 'home');
});

test('reload locks; unlock with master password works; wrong password shows an error', async ({
	page,
}) => {
	await signIn(page, ADMIN);
	await shot(page, 'unlock');
	await unlock(page, 'Wrong-Pw#1a2b3c4d5e6f');
	await expect(page.getByText('Wrong master password.')).toBeVisible();
	await expect(page).toHaveURL(/\/unlock$/);
	await unlock(page, MASTER_PASSWORD);
	await expect(page).toHaveURL(/\/$/);

	// The key lives in memory only: a reload forgets it.
	await page.reload();
	await expect(page).toHaveURL(/\/unlock$/);
	await unlock(page, MASTER_PASSWORD);
	await expect(page).toHaveURL(/\/$/);

	await page.getByRole('link', { name: 'Settings' }).click();
	await expect(page.getByTestId('master-form')).toBeVisible();
	await shot(page, 'settings');
});

test('admin invites a second user who registers via the link and cannot open /admin', async ({
	page,
	browser,
}) => {
	await signIn(page, ADMIN);
	await unlock(page, MASTER_PASSWORD);
	await page.getByRole('link', { name: 'Administration' }).click();
	await page.getByTestId('invite-form').getByRole('button').click();
	const link = (
		await page.getByText(/\/register\?invite=/).innerText()
	).trim();
	await shot(page, 'admin');

	const context = await browser.newContext();
	const guest = await context.newPage();
	const guestCsp: string[] = [];
	await watchCsp(guest, guestCsp);
	await guest.goto(link);
	await submitCredentials(guest, GUEST, 'Create account');
	await setMasterPassword(guest, MASTER_PASSWORD);
	await readCodesAndContinue(guest);

	// A page load locks the vault; after unlocking the user ends on home, not /admin.
	await guest.goto('/admin');
	await unlock(guest, MASTER_PASSWORD);
	await expect(guest).toHaveURL(/\/$/);
	await expect(
		guest.getByRole('link', { name: 'Administration' })
	).toHaveCount(0);
	expect(guestCsp).toEqual([]);
	await context.close();

	// The admin sees both accounts, both with keys.
	await page.reload();
	await unlock(page, MASTER_PASSWORD);
	await page.getByRole('link', { name: 'Administration' }).click();
	await expect(page.getByTestId('has-keys')).toHaveText(['Yes', 'Yes']);
});

test('recover with a recovery code sets a new master password; the code is marked used', async ({
	page,
}) => {
	await signIn(page, ADMIN);
	const recover = async (code: string) => {
		await page.getByRole('link', { name: /Use a recovery code/ }).click();
		await page.getByLabel('Recovery code').fill(code);
		await page.getByLabel('New master password').fill(NEW_MASTER_PASSWORD);
		await page
			.getByLabel('Repeat master password')
			.fill(NEW_MASTER_PASSWORD);
		await page
			.getByRole('button', { name: 'Recover', exact: true })
			.click();
		// A new master password needs a fresh session: confirm the login password once.
		const reauth = page.getByLabel('Login password', { exact: true });
		if (await reauth.isVisible({ timeout: 3_000 }).catch(() => false)) {
			await reauth.fill(LOGIN_PASSWORD);
			await pace(); // the re-sign-in counts, too
			await page
				.getByRole('button', { name: 'Recover', exact: true })
				.click();
		}
	};
	await recover(recoveryCodes[0]);
	await expect(page.getByText(/Your vault is unlocked/)).toBeVisible();
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect(page).toHaveURL(/\/$/);

	// New master password works after a reload ...
	await page.reload();
	await unlock(page, NEW_MASTER_PASSWORD);
	await expect(page).toHaveURL(/\/$/);

	// ... and the spent code does not work a second time.
	await page.reload();
	await recover(recoveryCodes[0]);
	await expect(
		page.getByText(
			'This recovery code does not fit, or it was already used.'
		)
	).toBeVisible();
});

test('no CSP violation during the whole flow', async ({ page, csp }) => {
	await signIn(page, ADMIN);
	await unlock(page, NEW_MASTER_PASSWORD);
	// Client-side navigation: a full page load would lock the vault again.
	await page.getByRole('link', { name: 'Settings' }).click();
	await expect(page.getByTestId('master-form')).toBeVisible();
	await page.getByRole('button', { name: 'Back' }).click();
	await page.getByRole('link', { name: 'Administration' }).click();
	await expect(page.getByTestId('invite-form')).toBeVisible();
	expect(csp).toEqual([]);

	// Self-test: a blocked inline script must show up, else the check above proves nothing.
	await page.evaluate(() => {
		const el = document.createElement('script');
		el.textContent = 'window.__x = 1';
		document.head.append(el);
	});
	await expect
		.poll(() => csp)
		.toContainEqual(expect.stringContaining('script-src'));
	csp.length = 0;
});
