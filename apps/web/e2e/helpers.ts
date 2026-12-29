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
// maildev inbox. `env` adds settings. Returns its stop.
export async function startMailServer(env: Record<string, string> = {}) {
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
			...env,
		},
		stdio: 'inherit',
	});
	try {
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
	} catch (error) {
		// A server that never answered must not hold its port for the next run.
		server.kill();
		throw error;
	}
	return () => void server.kill();
}

// The mails maildev caught that are not in `seen` (ids).
export type Mail = {
	id: string;
	subject: string;
	to: { address: string }[];
	html: string;
};
export async function newMails(seen: string[] = []) {
	const response = await fetch('http://wirevault_maildev:1080/api/email');
	const all = (await response.json()) as Mail[];
	return all.filter((m) => !seen.includes(m.id));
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

export type ShotOptions = {
	// The viewport for the shot (a board's size); the old one comes back.
	size?: { width: number; height: number };
	modes?: readonly ('light' | 'dark')[];
	// The app's language for each shot, `-en` in the name for English; the
	// language before comes back. Without it: as the page shows it.
	locales?: readonly ('de' | 'en')[];
	fullPage?: boolean;
};

// The one screenshot helper of the web E2E: the page as it is now, into
// `test-results/design/<name>[-en]-<mode>.png` for each colour scheme (both
// by default), with transitions off, or a switch of the scheme shows half
// done. Chromium only, and only in a photo run (WIREVAULT_SHOTS=1, which
// `npm run design:shots` sets), like the photos of the extension.
export async function shot(
	page: Page,
	name: string,
	{
		size,
		modes = ['light', 'dark'],
		locales,
		fullPage = false,
	}: ShotOptions = {}
) {
	if (!process.env.WIREVAULT_SHOTS) return;
	if (test.info().project.name !== 'chromium') return;
	const viewport = page.viewportSize();
	if (size) await page.setViewportSize(size);
	const before = locales && (await appLocale(page));
	for (const locale of locales ?? [undefined]) {
		if (locale) await appLocale(page, locale);
		const tag = locale === 'en' ? '-en' : '';
		for (const mode of modes) {
			await page.emulateMedia({ colorScheme: mode });
			await page.screenshot({
				path: `test-results/design/${name}${tag}-${mode}.png`,
				animations: 'disabled',
				fullPage,
			});
		}
	}
	if (before) await appLocale(page, before);
	await page.emulateMedia({ colorScheme: 'light' });
	if (size && viewport) await page.setViewportSize(viewport);
}

// A board's screen (docs/design/boards.md) from a spec that speaks English,
// at the board's size, in German like the boards (`<Board>-light.png`) and
// in English (`<Board>-en-light.png`).
export const boardShot = (page: Page, board: string) =>
	shot(page, board, {
		size: { width: 1440, height: 900 },
		locales: ['de', 'en'],
	});

// The running app's language (vue-i18n), switched to `to` if given; the
// vault stays unlocked, unlike after a reload.
const appLocale = (page: Page, to?: string) =>
	page.evaluate((code) => {
		const host = document.querySelector('#app') as unknown as {
			__vue_app__: {
				config: { globalProperties: { $i18n: { locale: string } } };
			};
		};
		const i18n = host.__vue_app__.config.globalProperties.$i18n;
		if (code) i18n.locale = code;
		return i18n.locale;
	}, to);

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
// A reload locks the vault: the suites run without the service worker that
// hands the key over (`serviceWorkers`, playwright.config.ts).
export async function reopen(page: Page) {
	await page.reload();
	await unlock(page, MASTER_PASSWORD);
}
// A page load locks the vault; the session cookie stays. Unlocking syncs,
// which also fulfils key requests and sets up recovery wraps.
export async function begin(page: Page, password = MASTER_PASSWORD) {
	await page.goto('/');
	// Open already if the page before handed the key over (lib/handover.ts):
	// the extension's suites, whose browser needs its service workers.
	const locked = page.getByLabel('Master password', { exact: true });
	await expect(locked.or(page.locator('[data-loaded="true"]'))).toBeVisible();
	if (await locked.isVisible()) await unlock(page, password);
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
	// A new entry is filled in in a dialog, maybe over the details of another
	// one: those of the new one show at its own address.
	const editor = page.getByTestId('item-editor');
	const isNew = await page
		.getByRole('dialog')
		.filter({ has: editor })
		.count();
	const before = page.url();
	await page.getByTestId('save').click();
	await expect(editor).toHaveCount(0);
	if (isNew) await expect(page).not.toHaveURL(before);
	await expect(page.getByTestId('item-detail')).toBeVisible();
}
// The older versions of the open entry, behind the same menu.
export async function openHistory(page: Page) {
	await page.getByTestId('item-more').click();
	await page.getByRole('menuitem', { name: /^(History|Verlauf)$/ }).click();
}
// A page behind a group of the sidebar, or the settings in the account menu.
const GROUPS: [RegExp, string[]][] = [
	[
		/^(Security|Sicherheit)$/,
		[
			'Security report',
			'Duplicates',
			'Emergency access',
			'Sicherheitsbericht',
			'Duplikate',
			'Notfallzugriff',
		],
	],
	[
		/^(Manage|Verwaltung)$/,
		[
			'Organisations',
			'Export and import',
			'Instance',
			'Organisationen',
			'Export und Import',
			'Instanz',
		],
	],
];
export async function openGroup(page: Page, name: RegExp) {
	const button = page.getByRole('button', { name });
	if ((await button.getAttribute('aria-expanded')) === 'false')
		await button.click();
}
export async function openPage(page: Page, name: string) {
	if (name === 'Settings' || name === 'Einstellungen') {
		await page.getByTestId('account-menu').click();
		await page.getByRole('menuitem', { name }).click();
		return;
	}
	const group = GROUPS.find(([, names]) => names.includes(name));
	if (group) await openGroup(page, group[0]);
	await link(page, name).click();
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
	await openPage(page, 'Organisations');
	await page.getByTestId('org-new').click();
	await page.getByTestId('org-name').fill(name);
	await page.getByTestId('org-create').click();
	await expect(page).toHaveURL(/\/orgs\/[^/]+$/);
	await page.getByRole('tab', { name: 'Policies' }).click();
	await expect(orgKeyFingerprint(page)).toHaveText(/^[0-9a-f ]{39}$/);
	return page.url().split('/').pop()!.split('?')[0];
}

// The org key's fingerprint on the org page's Policies tab. Only inside its
// panel: the members tab shows each member's key fingerprint with the same
// test id, and it stays in view until the tab switch (a route change) is done.
export const orgKeyFingerprint = (page: Page) =>
	page.getByRole('tabpanel', { name: 'Policies' }).getByTestId('fingerprint');

// No SMTP on the e2e server: the invitation link is shown instead of mailed.
export async function invite(
	page: Page,
	email: string,
	role: 'admin' | 'member' = 'member'
) {
	await page.getByTestId('invite-open').click();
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
	await openPage(page, 'Organisations');
	await page.getByRole('link', { name }).click();
	await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
	if (tab) await page.getByRole('tab', { name: tab }).click();
}
export async function openTeam(page: Page, org: string, team: string) {
	await openOrg(page, org, 'Teams');
	await page
		.locator('li[data-testid^="team-"]')
		.filter({ hasText: team })
		.getByTestId(/^team-open-/)
		.click();
	await expect(page.getByRole('dialog', { name: team })).toBeVisible();
}
// Org page, then the org list, then the vault.
export async function backToVault(page: Page) {
	await page.getByRole('link', { name: 'All items' }).click();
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
				.filter({ hasText: 'All members' })
				.getByTestId('team-status')
		).toHaveText('ready', { timeout: 2_000 });
	}).toPass({ timeout: 90_000 });
	await begin(page);
}

// The menu of the open list or vault: its entries by `data-value`.
export async function vaultMenu(page: Page, value: string) {
	await page.getByTestId('list-more').click();
	const menu = page.getByRole('menu');
	await expect(menu).toBeVisible();
	return menu.locator(`[data-value="${value}"]`);
}
// The private vault in the sidebar and the button that opens its folders.
export const privateVault = (page: Page) =>
	page.getByTestId('group-private').getByRole('button').first();
export const openFolders = (page: Page) =>
	page
		.getByTestId(/^vault-open-/)
		.first()
		.click();
// A folder or collection of the sidebar's trees.
export const treeNode = (page: Page, name: string) =>
	page
		.getByRole('tree')
		.locator('[data-testid^="folder-"], [data-testid^="collection-"]')
		.filter({ has: page.getByText(name, { exact: true }) });
// A new folder in the open vault or folder.
export async function newFolder(page: Page, name: string) {
	await (await vaultMenu(page, 'level.new')).click();
	await page.getByTestId('folder-name').fill(name);
	await page.getByTestId('folder-submit').click();
	await expect(treeNode(page, name)).toBeVisible();
}
// Whether the open vault can be shared, by its menu.
export async function expectShareable(page: Page, shareable: boolean) {
	await expect(await vaultMenu(page, 'share')).toHaveCount(shareable ? 1 : 0);
	await page.keyboard.press('Escape');
	await expect(page.getByRole('menu')).toHaveCount(0);
}
export const openShare = async (page: Page) =>
	(await vaultMenu(page, 'share')).click();

// Gives `email` access to the open org vault with `role`.
export async function share(page: Page, email: string, role: string) {
	await openShare(page);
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
