import { createHmac } from 'node:crypto';
import { expect, test as base, type Page } from '@playwright/test';

// Strong enough for the strength check, different from each other.
export const LOGIN_PASSWORD = 'Login-Pw!4f7Qz9Lm2Xv';
export const MASTER_PASSWORD = 'Master-Pw#8kT3rNw5Yb1';
export const NEW_MASTER_PASSWORD = 'Fresh-Pw$6hD9sJe2Uc7';
export const ADMIN = 'admin@example.test';
export const GUEST = 'guest@example.test';

// Firefox rarely surfaces CSP reports as console events, so also collect the
// DOM `securitypolicyviolation` events. The binding survives navigations
// (reloads), unlike a window variable.
export async function watchCsp(page: Page, sink: string[]) {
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
export const test = base.extend<{ csp: string[] }>({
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
export async function shot(page: Page, name: string) {
	if (test.info().project.name !== 'chromium') return;
	await page.screenshot({
		path: `test-results/screenshots/${name}.png`,
		fullPage: true,
	});
}

// The server limits sign-ins and sign-ups to three per address and path
// (better-auth): its count starts again only after ten seconds without a
// request, however far apart the requests before were. `authTimes` is the
// current run of requests; stay at two per run, which also covers the
// window's edge. A spec pushes two times to start with a quiet window.
export const authTimes: number[] = [];
export async function pace() {
	const window = 10_500;
	const quiet = (authTimes.at(-1) ?? 0) + window - Date.now();
	if (quiet > 0 && authTimes.length >= 2)
		await new Promise((r) => setTimeout(r, quiet));
	if (quiet <= 0 || authTimes.length >= 2) authTimes.length = 0;
	authTimes.push(Date.now());
}

// A code from just before a period boundary can expire in flight, and the
// verify calls (5 per minute and account) share the limiter's window with the
// sign-ins: pace first, then wait for a fresh period if it is nearly over.
export async function freshTotp(secret: string) {
	await pace();
	const left = 30_000 - (Date.now() % 30_000);
	if (left < 3_000) await new Promise((r) => setTimeout(r, left + 100));
	return totp(secret);
}

// RFC 6238 (SHA1, 6 digits, 30 s) from a base32 secret.
export function totp(secret: string) {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
	let bits = '';
	for (const c of secret)
		bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
	const key = Buffer.from(
		(bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2))
	);
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
	const h = createHmac('sha1', key).update(counter).digest();
	const o = h[h.length - 1] & 15;
	return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(
		6,
		'0'
	);
}

export async function submitCredentials(
	page: Page,
	email: string,
	button: string
) {
	await pace();
	await page.getByLabel('Email').fill(email);
	await page
		.getByLabel('Login password', { exact: true })
		.fill(LOGIN_PASSWORD);
	await page.getByRole('button', { name: button, exact: true }).click();
}

export async function setMasterPassword(page: Page, password: string) {
	await expect(page).toHaveURL(/\/master-password$/);
	await page.getByLabel('Master password', { exact: true }).fill(password);
	await page.getByLabel('Repeat master password').fill(password);
	await page.getByRole('button', { name: 'Set master password' }).click();
	await expect(page).toHaveURL(/\/recovery-codes$/);
}

export async function readCodesAndContinue(page: Page) {
	const codes = await page.locator('ul.font-mono li').allInnerTexts();
	expect(codes.length).toBeGreaterThan(0);
	await page.getByText('I have stored the codes safely').click();
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect(page).toHaveURL(/\/$/);
	return codes;
}

export async function signIn(page: Page, email: string) {
	await page.goto('/login');
	await submitCredentials(page, email, 'Sign in');
	await expect(page).toHaveURL(/\/unlock$/);
}

export async function unlock(page: Page, password: string) {
	await page.getByLabel('Master password', { exact: true }).fill(password);
	await page.getByRole('button', { name: 'Unlock' }).click();
}

// Vault view helpers shared by the vault and transfer specs.
export const list = (page: Page) => page.getByRole('list', { name: 'Items' });
export const row = (page: Page, title: string) =>
	list(page).getByRole('link', { name: title });
// A reload locks the vault: the key lives in memory only.
export async function reopen(page: Page) {
	await page.reload();
	await unlock(page, MASTER_PASSWORD);
	await expect(page.getByTestId('new-item')).toBeVisible();
}
// A page load locks the vault; the session cookie stays.
export async function begin(page: Page) {
	await page.goto('/');
	await unlock(page, MASTER_PASSWORD);
	await expect(page.getByTestId('new-item')).toBeVisible();
}
export async function newItem(page: Page, type: string, title: string) {
	await page.getByTestId('new-item').selectOption(type);
	await page.getByTestId('title').fill(title);
}
export async function save(page: Page) {
	await page.getByTestId('save').click();
	await expect(page.getByTestId('item-detail')).toBeVisible();
}
export const link = (page: Page, name: string) =>
	page.getByRole('link', { name, exact: true });

// Organisation helpers for the specs with several accounts. The first
// account creates the organisation and waits for its key.
export async function createOrg(page: Page, name: string) {
	await page.goto('/');
	await expect(page).toHaveURL(/\/setup$/);
	await submitCredentials(page, ADMIN, 'Create account');
	await setMasterPassword(page, MASTER_PASSWORD);
	await readCodesAndContinue(page);
	await page.getByRole('link', { name: 'Organisations' }).click();
	await page.getByTestId('org-name').fill(name);
	await page.getByTestId('org-create').click();
	await expect(page).toHaveURL(/\/orgs\/[^/]+$/);
	await page.getByRole('tab', { name: 'Settings' }).click();
	await expect(
		page.locator('[data-testid=fingerprint]:visible').first()
	).toHaveText(/^[0-9a-f ]{39}$/);
	return page.url().split('/').pop()!;
}

// No SMTP on the e2e server: the invitation link is shown instead of mailed.
export async function invite(page: Page, email: string) {
	await page.getByRole('tab', { name: 'Invitations' }).click();
	await page.getByTestId('invite-email').fill(email);
	await page.getByTestId('invite-role').selectOption('member');
	await page.getByTestId('invite-submit').click();
	const text = await page.getByTestId(`invitation-${email}`).innerText();
	return /\S*\/invite\/org\/\S+/.exec(text)![0];
}

// The invitee registers through the link, sets up keys and joins; the next
// unlock's sync creates the membership key.
export async function join(page: Page, inviteLink: string, email: string) {
	await page.goto(inviteLink);
	await expect(page.getByLabel('Email')).toHaveValue(email);
	await pace();
	await page
		.getByLabel('Login password', { exact: true })
		.fill(LOGIN_PASSWORD);
	await page
		.getByRole('button', { name: 'Create account', exact: true })
		.click();
	await expect(page).toHaveURL(/\/master-password\?to=/);
	await page
		.getByLabel('Master password', { exact: true })
		.fill(MASTER_PASSWORD);
	await page.getByLabel('Repeat master password').fill(MASTER_PASSWORD);
	await page.getByRole('button', { name: 'Set master password' }).click();
	await expect(page).toHaveURL(/\/recovery-codes/);
	await page.getByText('I have stored the codes safely').click();
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect(page).toHaveURL(/\/invite\/org\//);
	await page.getByTestId('invite-join').click();
	await expect(page).toHaveURL(/\/orgs\/[^/]+$/);
	await begin(page);
}

export async function openOrg(page: Page, name: string, tab: string) {
	await page.getByRole('link', { name: 'Organisations' }).click();
	await page.getByRole('link', { name }).click();
	await page.getByRole('tab', { name: tab }).click();
}

// The org data vault (templates, collections) reaches members through the
// all-members team: wait until `page` holds its key. `manager`'s unlock
// creates the key and fulfils the members' requests.
export async function allMembersKey(
	page: Page,
	org: string,
	manager: Page = page
) {
	await expect(async () => {
		if (manager !== page) await begin(manager);
		await begin(page);
		await openOrg(page, org, 'Teams');
		await expect(
			page
				.locator('li[data-testid^="team-"]')
				.filter({
					has: page.getByRole('button', { name: 'All members' }),
				})
				.getByTestId('team-status')
		).toHaveText('ready', { timeout: 2_000 });
	}).toPass({ timeout: 90_000 });
	await begin(page);
}

// Gives `email` access to the open org vault with `role`.
export async function share(page: Page, email: string, role: string) {
	await page.getByTestId('vault-share').click();
	const dialog = page.getByRole('dialog');
	await dialog.getByTestId('share-role').selectOption(role);
	await dialog
		.locator('li', { hasText: email })
		.getByRole('button', { name: 'Add' })
		.click();
	await expect(
		dialog.locator('li', { hasText: email }).getByTestId('grant-role')
	).toHaveValue(role);
	await page.keyboard.press('Escape');
}
