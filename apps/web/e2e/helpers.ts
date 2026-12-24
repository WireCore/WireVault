import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join as joinPath } from 'node:path';
import { expect, test as base, type Page } from '@playwright/test';

// Strong enough for the strength check, different from each other.
export const LOGIN_PASSWORD = 'Login-Pw!4f7Qz9Lm2Xv';
export const MASTER_PASSWORD = 'Master-Pw#8kT3rNw5Yb1';
export const NEW_MASTER_PASSWORD = 'Fresh-Pw$6hD9sJe2Uc7';
export const ADMIN = 'admin@example.test';
export const GUEST = 'guest@example.test';

// The e2e server's settings (playwright.config.ts). Test values only.
export const SERVER_ENV = {
	BETTER_AUTH_SECRET: 'e2e-test-secret-0123456789abcdef0123456789',
	WEB_ROOT: 'apps/web/dist',
	HIBP_MODE: 'offline',
	HIBP_DATA_DIR: 'apps/web/e2e/fixtures/hibp',
	// Three browsers share one address and every load fetches the assets.
	RATE_LIMIT_MAX: '6000',
	LOG_LEVEL: 'warn',
	// The default /data/files does not exist in the e2e container.
	STORAGE_PATH: '/tmp/wirevault-e2e-files',
	// E2E_STORAGE=s3 runs the file specs (send, attachments) over the S3
	// driver against the compose service `wirevault_s3` (profile `s3`).
	...(process.env.E2E_STORAGE === 's3'
		? {
				STORAGE_DRIVER: 's3',
				S3_ENDPOINT: 'http://s3:9000',
				S3_BUCKET: 'wirevault',
				S3_ACCESS_KEY_ID: 'wirevault',
				S3_SECRET_ACCESS_KEY: 'wirevault-s3',
				S3_FORCE_PATH_STYLE: 'true',
			}
		: {}),
	// The test route that ends an emergency wait (emergency.spec.ts).
	WIREVAULT_TEST_ROUTES: '1',
};

// The same server on the same database with mail to maildev (of the dev
// Compose project), on port 8090, for the specs that need mail
// (recovery.spec.ts): with mail every sign-up waits for a verified address
// and invitations are no longer shown as a link. Its mails stay in the
// maildev inbox. Returns its stop.
export async function startMailServer() {
	const server = spawn('node', ['apps/server/dist/server.js'], {
		cwd: '../..',
		env: {
			...process.env,
			...SERVER_ENV,
			PUBLIC_URL: 'http://localhost:8090',
			SERVER_PORT: '8090',
			SMTP_HOST: 'wirevault_maildev',
			SMTP_PORT: '1025',
			SMTP_FROM: 'wirevault@example.test',
		},
		stdio: 'inherit',
	});
	await expect
		.poll(
			() =>
				fetch('http://localhost:8090/health').then(
					(r) => r.ok,
					() => false
				),
			{ timeout: 60_000 }
		)
		.toBe(true);
	return () => void server.kill();
}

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
// request, however far apart the requests before were. The times are the
// current run of requests; stay at two per run, which also covers the
// window's edge. They live in a file of the run's output directory (emptied
// when a run starts), so a worker that restarts after a failure goes on with
// them.
const paceFile = () => joinPath(test.info().project.outputDir, '.pace.json');
function authTimes(): number[] {
	try {
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- the run's output directory
		return JSON.parse(readFileSync(paceFile(), 'utf8')) as number[];
	} catch {
		return [];
	}
}
function saveAuthTimes(times: number[]) {
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the run's output directory
	mkdirSync(dirname(paceFile()), { recursive: true });
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the run's output directory
	writeFileSync(paceFile(), JSON.stringify(times));
}
// A spec starts with a quiet window: the next `pace()` waits it out.
export function quietStart() {
	saveAuthTimes([Date.now(), Date.now()]);
}
export async function pace() {
	const times = authTimes();
	const window = 10_500;
	const quiet = (times.at(-1) ?? 0) + window - Date.now();
	if (quiet > 0 && times.length >= 2)
		await new Promise((r) => setTimeout(r, quiet));
	if (quiet <= 0 || times.length >= 2) times.length = 0;
	times.push(Date.now());
	saveAuthTimes(times);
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
	await vaultLoaded(page);
	return codes;
}

export async function signIn(page: Page, email: string) {
	await page.goto('/login');
	await submitCredentials(page, email, 'Sign in');
	await expect(page).toHaveURL(/\/unlock$/);
}

// Unlocks and waits on the vault view for its first load (`vaultLoaded`);
// an unlock that lands elsewhere (or stays) must use submitUnlock().
export async function unlock(page: Page, password: string) {
	await submitUnlock(page, password);
	await vaultLoaded(page);
}
// Only types the master password and submits it (a wrong one stays here).
export async function submitUnlock(page: Page, password: string) {
	await page.getByLabel('Master password', { exact: true }).fill(password);
	await page.getByRole('button', { name: 'Unlock' }).click();
}

// The vault view's first load is done. Until then the sidebar's vault list
// (empty at mount; the first unlock even creates the private vault) grows
// above its links and buttons, and Firefox can split a click across that
// re-render: pressed on one element, released on another, so nothing
// happens. Wait for this before the first click after landing in the vault.
export async function vaultLoaded(page: Page) {
	await expect(page.locator('[data-loaded="true"]')).toBeVisible();
}

// Vault view helpers shared by the vault and transfer specs.
export const list = (page: Page) => page.getByRole('list', { name: 'Items' });
export const row = (page: Page, title: string) =>
	list(page).getByRole('link', { name: title });
// A reload locks the vault: the key lives in memory only.
export async function reopen(page: Page) {
	await page.reload();
	await unlock(page, MASTER_PASSWORD);
}
// A page load locks the vault; the session cookie stays. Unlocking syncs,
// which also fulfils key requests and sets up recovery wraps.
export async function begin(page: Page, password = MASTER_PASSWORD) {
	await page.goto('/');
	await unlock(page, password);
}
export async function newItem(page: Page, type: string, title: string) {
	await page.getByTestId('new-item').click();
	await page.getByTestId(`type-${type}`).click();
	await page.getByTestId('title').fill(title);
}
// An own or org type, by the name on its card.
export async function newItemOfType(page: Page, name: string, title: string) {
	await page.getByTestId('new-item').click();
	await page
		.getByTestId('type-chooser')
		.getByRole('button', { name })
		.click();
	await page.getByTestId('title').fill(title);
}
// The SSH key field offers import or generate, one at a time.
export async function generateSshKey(page: Page) {
	await page
		.getByTestId('ssh-mode')
		.getByText('Generate new', { exact: true })
		.click();
	await page.getByTestId('ssh-generate').click();
}
// The "more" menu of the open entry.
export async function moveToTrash(page: Page) {
	await page.getByTestId('item-more').click();
	await page.getByRole('menuitem', { name: 'Move to trash' }).click();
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
export async function invite(
	page: Page,
	email: string,
	role: 'admin' | 'member' = 'member'
) {
	await page.getByRole('tab', { name: 'Invitations' }).click();
	await page.getByTestId('invite-email').fill(email);
	await page.getByTestId('invite-role').selectOption(role);
	await page.getByTestId('invite-submit').click();
	const text = await page.getByTestId(`invitation-${email}`).innerText();
	return /\S*\/invite\/org\/\S+/.exec(text)![0];
}

// The invitee registers through the link (to `org`, if given), sets up keys
// and joins; the next unlock's sync creates the membership key. Returns the
// recovery codes.
export async function join(
	page: Page,
	inviteLink: string,
	email: string,
	org?: string
) {
	await page.goto(inviteLink);
	if (org)
		await expect(page.getByTestId('invite-summary')).toContainText(org);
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
	const codes = await page.locator('ul.font-mono li').allInnerTexts();
	await page.getByText('I have stored the codes safely').click();
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect(page).toHaveURL(/\/invite\/org\//);
	await page.getByTestId('invite-join').click();
	await expect(page).toHaveURL(/\/orgs\/[^/]+$/);
	await begin(page);
	return codes;
}

// From the vault: the org's page, on `tab` if given.
export async function openOrg(page: Page, name: string, tab?: string) {
	await page.getByRole('link', { name: 'Organisations' }).click();
	await page.getByRole('link', { name }).click();
	await expect(page.getByRole('heading', { name })).toBeVisible();
	if (tab) await page.getByRole('tab', { name: tab }).click();
}
export async function openTeam(page: Page, org: string, team: string) {
	await openOrg(page, org, 'Teams');
	await page.getByRole('button', { name: team, exact: true }).click();
	await expect(page.getByTestId('team-name')).toHaveText(team);
}
// Org page, then the org list, then the vault.
export async function backToVault(page: Page) {
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await page.getByRole('button', { name: 'Back', exact: true }).click();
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

// The account menu of the header (the settings page has no sign-out button).
export async function signOutViaMenu(page: Page) {
	await page.getByTestId('account-menu').click();
	await page.getByRole('menuitem', { name: 'Sign out' }).click();
}
