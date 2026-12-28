import { execFileSync } from 'node:child_process';
import { expect } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	ADMIN,
	GUEST,
	LOGIN_PASSWORD,
	MASTER_PASSWORD,
	NEW_MASTER_PASSWORD,
	quietStart,
	freshTotp,
	pace,
	readCodesAndContinue,
	setMasterPassword,
	shot,
	signIn,
	submitCredentials,
	submitUnlock,
	test,
	unlock,
	watchCsp,
	signOutViaMenu,
} from './helpers';

// The tests build on each other (one instance, one admin) and run once per
// browser against the same database, so every run starts from an empty one.
test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

let recoveryCodes: string[] = [];

test.beforeAll(() => {
	assertE2eDatabase();
	// The other browser's worker may have signed in just before this one starts.
	quietStart();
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

	// The account menu of the header names the account.
	await page.getByTestId('account-menu').click();
	await expect(page.getByText(`Signed in as ${ADMIN}`)).toBeVisible();
	await page.keyboard.press('Escape');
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
	await submitUnlock(page, 'Wrong-Pw#1a2b3c4d5e6f');
	await expect(page.getByText('Wrong master password.')).toBeVisible();
	await expect(page).toHaveURL(/\/unlock$/);
	await unlock(page, MASTER_PASSWORD);
	await expect(page).toHaveURL(/\/$/);

	// Without a service worker a reload forgets the key (reload.spec.ts: with).
	await page.reload();
	await expect(page).toHaveURL(/\/unlock$/);
	await unlock(page, MASTER_PASSWORD);
	await expect(page).toHaveURL(/\/$/);

	await page.getByRole('link', { name: 'Settings' }).click();
	await page.getByRole('link', { name: 'Master password' }).click();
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
			// The recovery runs again by itself after the confirmation.
			await page
				.getByRole('button', { name: 'Confirm', exact: true })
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

	// ... and the spent code does not work a second time. Its wrap is used,
	// so the client tries the seven others, one KDF each, before it says so:
	// seconds of work, more than the default 5 s on a busy machine.
	await page.reload();
	await recover(recoveryCodes[0]);
	await expect(
		page.getByText(
			'This recovery code does not fit, or it was already used.'
		)
	).toBeVisible({ timeout: 30_000 });
});

test('two-factor sign-in: set up with QR and secret, sign in with the code, turn off', async ({
	page,
	csp,
}) => {
	await signIn(page, ADMIN);
	await unlock(page, NEW_MASTER_PASSWORD);
	await page.getByRole('link', { name: 'Settings' }).click();
	const section = page.getByTestId('two-factor');
	await section.getByRole('button', { name: 'Turn on', exact: true }).click();
	await section.getByLabel('Login password').fill(LOGIN_PASSWORD);
	await section.getByRole('button', { name: 'Confirm' }).click();
	await expect(section.locator('svg[role=img]')).toBeVisible();
	await shot(page, 'two-factor-setup');
	const secret = ((await section.locator('code').innerText()) ?? '').replace(
		/\s/g,
		''
	);
	await section
		.getByLabel('Code from your app')
		.fill(await freshTotp(secret));
	await section
		.getByRole('button', { name: 'Turn on two-factor sign-in' })
		.click();
	await expect(section.locator('ul.font-mono li')).toHaveCount(10);
	await section.getByText('I have stored the backup codes safely').click();
	await section.getByRole('button', { name: 'Done' }).click();
	await expect(section.getByText('Two-factor sign-in is on.')).toBeVisible();

	// Sign in again: password first, then the second step.
	await signOutViaMenu(page);
	await expect(page).toHaveURL(/\/login$/);
	await page.goto('/login');
	await submitCredentials(page, ADMIN, 'Sign in');
	await expect(page.getByTestId('totp-form')).toBeVisible();
	await shot(page, 'two-factor-step');
	await page.getByLabel('Code from your app').fill(await freshTotp(secret));
	await page.getByRole('button', { name: 'Verify' }).click();
	await expect(page).toHaveURL(/\/unlock$/);
	await unlock(page, NEW_MASTER_PASSWORD);
	await page.getByRole('link', { name: 'Settings' }).click();
	await section.getByRole('button', { name: 'Turn off' }).click();
	await section.getByLabel('Login password').fill(LOGIN_PASSWORD);
	await section.getByRole('button', { name: 'Confirm' }).click();
	await expect(section.getByText('Two-factor sign-in is off.')).toBeVisible();
	// The verify call shares the sign-in limiter's window: leave it empty.
	await pace();
	await pace();
	expect(csp).toEqual([]);
});

test('passkey: add, sign in without a password, delete', async ({
	page,
	browserName,
	csp,
}) => {
	test.skip(
		browserName !== 'chromium',
		'Needs the CDP virtual authenticator, which only Chromium has'
	);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('WebAuthn.enable');
	await cdp.send('WebAuthn.addVirtualAuthenticator', {
		options: {
			protocol: 'ctap2',
			transport: 'internal',
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
		},
	});
	await signIn(page, ADMIN);
	await unlock(page, NEW_MASTER_PASSWORD);
	await page.getByRole('link', { name: 'Settings' }).click();
	const section = page.getByTestId('passkeys');
	await section.getByLabel('Name of the passkey').fill('E2E key');
	await section.getByRole('button', { name: 'Add passkey' }).click();
	await expect(section.getByText('E2E key')).toBeVisible();
	await shot(page, 'passkeys');

	await signOutViaMenu(page);
	await expect(page).toHaveURL(/\/login$/);
	// With a passkey and without TOTP the password alone is refused (A-PK).
	await submitCredentials(page, ADMIN, 'Sign in');
	await expect(
		page.getByText('This account signs in with a passkey.')
	).toBeVisible();
	await expect(page).toHaveURL(/\/login$/);
	await pace();
	await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
	await expect(page).toHaveURL(/\/unlock$/);
	await unlock(page, NEW_MASTER_PASSWORD);
	await page.getByRole('link', { name: 'Settings' }).click();
	await section.getByRole('button', { name: 'Delete' }).click();
	await page
		.getByRole('button', { name: 'Delete', exact: true })
		.last()
		.click();
	await expect(section.getByText('No passkeys yet.')).toBeVisible();
	expect(csp).toEqual([]);
});

test('no CSP violation during the whole flow', async ({ page, csp }) => {
	await signIn(page, ADMIN);
	await unlock(page, NEW_MASTER_PASSWORD);
	// Client-side navigation: a full page load would lock the vault again.
	await page.getByRole('link', { name: 'Settings' }).click();
	await page.getByRole('link', { name: 'Master password' }).click();
	await expect(page.getByTestId('master-form')).toBeVisible();
	await page
		.getByRole('link', { name: 'Administration', exact: true })
		.first()
		.click();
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
