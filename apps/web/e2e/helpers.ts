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

// The server limits sign-ins and sign-ups to three per ten seconds and
// address; stay at two per window, which also covers its window edges.
export const authTimes: number[] = [];
export async function pace() {
	const window = 10_500;
	while (authTimes.filter((t) => Date.now() - t < window).length >= 2) {
		await new Promise((r) => setTimeout(r, 250));
	}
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
