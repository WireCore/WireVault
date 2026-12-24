import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
	expect,
	type BrowserContext,
	type Locator,
	type Page,
} from '@playwright/test';
import { assertE2eDatabase, query } from './database';
import {
	ADMIN,
	GUEST,
	LOGIN_PASSWORD,
	MASTER_PASSWORD,
	NEW_MASTER_PASSWORD,
	createOrg,
	invite,
	join,
	newItem,
	pace,
	quietStart,
	row,
	save,
	shot,
	signIn,
	startMailServer,
	submitCredentials,
	submitUnlock,
	test,
	unlock,
	watchCsp,
} from './helpers';

// Emergency access with three accounts: A (owner, the only holder of its
// org's key), B (a trusted person for `view`) and C (one for `takeover`).
// Every step runs on the twin server with mail (`startMailServer`, port
// 8090): without mail the server refuses emergency access (EM-MAIL), and the
// mails of each step reach maildev. Both servers run with
// WIREVAULT_TEST_ROUTES=1 (SERVER_ENV), so the wait ends at once through the
// test route.
const THIRD = 'third@example.test';
const ORG = 'Emergency-Org-Marker';
const PRIVATE_ITEM = 'Emergency-Private-Item';
const OWN_ITEM_C = 'Emergency-Own-Item-C';
const FILE = 'emergency-scan.txt';
const FILE_CONTENT = Buffer.from('Only for emergencies.\n');
const MAIL_SERVER = 'http://localhost:8090';
const MAILDEV = 'http://wirevault_maildev:1080';

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let contexts: BrowserContext[] = [];
let a: Page;
let b: Page;
let c: Page;
const csp: string[] = [];
let stopMailServer: (() => void) | undefined;

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	stopMailServer = await startMailServer();
	const pages: Page[] = [];
	for (let i = 0; i < 3; i++) {
		const context = await browser.newContext();
		contexts.push(context);
		const page = await context.newPage();
		await watchCsp(page, csp);
		pages.push(page);
	}
	[a, b, c] = pages;
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	for (const context of contexts) await context.close();
	contexts = [];
	stopMailServer?.();
});

type Mail = {
	id: string;
	subject: string;
	to: { address: string }[];
	html: string;
};
async function newMails(seen: string[] = []) {
	const all = (await (await fetch(`${MAILDEV}/api/email`)).json()) as Mail[];
	return all.filter((m) => !seen.includes(m.id));
}
const seenMails = async () => (await newMails()).map((m) => m.id);
// The mails after `seen`, as "address: subject", sorted.
async function expectMails(seen: string[], expected: string[]) {
	await expect
		.poll(
			async () =>
				(await newMails(seen))
					.map((m) => `${m.to[0].address}: ${m.subject}`)
					.sort(),
			{ timeout: 30_000 }
		)
		.toEqual([...expected].sort());
}

// The board's screen for the design run (Phase 7), light and dark at the
// board's size, into the folder of `npm run design:shots`. This spec speaks
// English; the boards are German, so the language of the running app is
// switched for the shot (the vault stays unlocked), `<Board>-light.png` in
// German and `<Board>-en-light.png` in English. Chromium only.
async function designShot(page: Page, board: string) {
	if (test.info().project.name !== 'chromium') return;
	const size = page.viewportSize();
	await page.setViewportSize({ width: 1440, height: 900 });
	const setLocale = (code: string) =>
		page.evaluate((c) => {
			const host = document.querySelector('#app') as unknown as {
				__vue_app__: {
					config: { globalProperties: { $i18n: { locale: string } } };
				};
			};
			host.__vue_app__.config.globalProperties.$i18n.locale = c;
		}, code);
	for (const [code, tag] of [
		['de', ''],
		['en', '-en'],
	] as const) {
		await setLocale(code);
		for (const mode of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: mode });
			await page.screenshot({
				path: `test-results/design/${board}${tag}-${mode}.png`,
				animations: 'disabled',
			});
		}
	}
	await page.emulateMedia({ colorScheme: 'light' });
	if (size) await page.setViewportSize(size);
}

// The vault on the mail server (a page load locks it), then the emergency
// page through the sidebar.
async function openEmergency(page: Page, password = MASTER_PASSWORD) {
	await page.goto(`${MAIL_SERVER}/`);
	await unlock(page, password);
	await page
		.getByRole('link', { name: 'Emergency access', exact: true })
		.click();
	await expect(
		page.getByRole('heading', { name: 'Your trusted people' })
	).toBeVisible();
}
const contact = (page: Page, email: string) =>
	page.getByTestId(`contact-${email}`);
const trusted = (page: Page) => page.getByTestId(`trusted-${ADMIN}`);
async function contactId(email: string) {
	const [row] = await query<{ id: string }>(
		"SELECT id FROM EmergencyContact WHERE email = ? AND state <> 'revoked'",
		[email]
	);
	return row.id;
}
// The test route ends the wait of a request at once (owner or person).
async function elapse(page: Page, email: string) {
	const response = await page.request.post(
		`${MAIL_SERVER}/api/v1/test/emergency/${await contactId(email)}/elapse`
	);
	expect(response.status()).toBe(204);
}
// The person's own sync: vaults through emergency access in it.
async function emergencyVaults(page: Page) {
	const response = await page.request.get(`${MAIL_SERVER}/api/v1/sync`);
	expect(response.ok()).toBe(true);
	const data = (await response.json()) as {
		vaults: { id: string; via: string }[];
	};
	return data.vaults.filter((v) => v.via === 'emergency');
}

async function confirmDialog(page: Page) {
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Confirm', exact: true })
		.click();
}

test('A, the only org key holder, has a private item; B and C join the org as members', async () => {
	await createOrg(a, ORG);
	const linkB = await invite(a, GUEST, 'member');
	const linkC = await invite(a, THIRD, 'member');
	await join(b, linkB, GUEST, ORG);
	await join(c, linkC, THIRD, ORG);
	await a.goto('/');
	await unlock(a, MASTER_PASSWORD);
	await newItem(a, 'login', PRIVATE_ITEM);
	await save(a);
	await a.getByTestId('attachment-input').setInputFiles({
		name: FILE,
		mimeType: 'text/plain',
		buffer: FILE_CONTENT,
	});
	await expect(a.getByTestId('attachment-name')).toHaveText([FILE]);
	// C's own data, which a takeover must not touch.
	await c.goto('/');
	await unlock(c, MASTER_PASSWORD);
	await newItem(c, 'login', OWN_ITEM_C);
	await save(c);
});

// The owner compares the person's fingerprint once and confirms it: only
// then do the wraps go out.
async function confirmKey(email: string) {
	const row = contact(a, email);
	await expect(row.getByTestId('contact-key-new')).toBeVisible();
	await expect(row.getByTestId('fingerprint')).toHaveText(/^[0-9a-f ]{39}$/);
	await row.getByTestId('contact-confirm-key').click();
	await confirmDialog(a);
}

test("A invites B to view; B accepts; nothing goes out before A confirms B's fingerprint, then the sealed wraps; B asks; A rejects during the wait and B gets nothing", async () => {
	let seen = await seenMails();
	await openEmergency(a);
	await a.getByTestId('emergency-email').fill(GUEST);
	await a.getByTestId('emergency-kind').selectOption('view');
	await a.getByTestId('emergency-wait').fill('3');
	await a.getByTestId('emergency-invite-submit').click();
	await expect(a.getByTestId('emergency-info')).toHaveText(
		'Invitation sent, if an account with this address exists.'
	);
	await expect(contact(a, GUEST).getByTestId('contact-state')).toHaveText(
		'invited'
	);
	await expectMails(seen, [
		`${GUEST}: You are asked to be an emergency contact`,
	]);

	seen = await seenMails();
	await openEmergency(b);
	await trusted(b).getByTestId('trusted-accept').click();
	await expect(trusted(b).getByTestId('trusted-state')).toHaveText(
		'accepted'
	);
	await expectMails(seen, [`${ADMIN}: Your emergency contact accepted`]);

	// A's visit sends nothing to a key A has not confirmed; after the
	// confirmation every private vault key goes to B's key, sealed.
	seen = await seenMails();
	await openEmergency(a);
	const id = await contactId(GUEST);
	await shot(a, 'emergency-confirm-key');
	await expect(contact(a, GUEST).getByTestId('contact-state')).toHaveText(
		'accepted'
	);
	expect(
		await query('SELECT id FROM VaultGrant WHERE emergencyContactId = ?', [
			id,
		])
	).toEqual([]);
	await confirmKey(GUEST);
	await expect(contact(a, GUEST).getByTestId('contact-state')).toHaveText(
		'ready'
	);
	await expect(
		contact(a, GUEST).getByTestId('contact-confirm-key')
	).toHaveCount(0);
	await shot(a, 'emergency-owner');
	const grants = await query<{ state: string; role: string }>(
		'SELECT state, role FROM VaultGrant WHERE emergencyContactId = ?',
		[id]
	);
	expect(grants).toEqual([{ state: 'sealed', role: 'read' }]);
	await expectMails(seen, [`${GUEST}: Emergency access is set up`]);

	seen = await seenMails();
	await openEmergency(b);
	await trusted(b).getByTestId('trusted-request').click();
	await expect(trusted(b).getByTestId('trusted-remaining')).toHaveText(
		/\((3|2) days left\)/
	);
	await expectMails(seen, [
		`${ADMIN}: Urgent: emergency access to your account was requested`,
	]);
	const [urgent] = await newMails(seen);
	expect(urgent.html).toContain(`${MAIL_SERVER}/emergency`);

	seen = await seenMails();
	await openEmergency(a);
	await expect(a.getByTestId(`contact-request-${GUEST}`)).toBeVisible();
	await designShot(a, 'Notfallzugriff');
	await a
		.getByTestId(`contact-request-${GUEST}`)
		.getByTestId('contact-reject')
		.click();
	await expect(contact(a, GUEST).getByTestId('contact-state')).toHaveText(
		'rejected'
	);
	await expectMails(seen, [
		`${GUEST}: Your request for emergency access was rejected`,
	]);

	// Nothing reaches B: not the sync, not the vault page.
	await b.goto(`${MAIL_SERVER}/`);
	await unlock(b, MASTER_PASSWORD);
	expect(await emergencyVaults(b)).toEqual([]);
	await expect(b.locator('[data-testid^="emergency-group-"]')).toHaveCount(0);
	expect(
		await query(
			"SELECT id FROM VaultGrant WHERE emergencyContactId = ? AND state <> 'sealed'",
			[id]
		)
	).toEqual([]);
});

test("B asks again, the wait ends, and B reads A's private vault read only, apart from its own", async () => {
	await openEmergency(b);
	await trusted(b).getByTestId('trusted-request').click();
	await expect(trusted(b).getByTestId('trusted-state')).toHaveText(
		'access requested'
	);
	const seen = await seenMails();
	await elapse(b, GUEST);
	await expectMails(seen, [
		`${ADMIN}: Emergency access was granted`,
		`${GUEST}: Emergency access was granted`,
	]);

	await b.goto(`${MAIL_SERVER}/`);
	await unlock(b, MASTER_PASSWORD);
	expect(await emergencyVaults(b)).toHaveLength(1);
	const area = b.locator('[data-testid^="emergency-group-"]');
	await expect(area).toContainText('Emergency access:');
	// Never among B's own vaults or items.
	await expect(b.getByTestId('group-private')).not.toContainText('Emergency');
	await expect(row(b, PRIVATE_ITEM)).toHaveCount(0);

	await area.getByRole('link', { name: 'Private' }).click();
	await expect(b.getByTestId('emergency-read-only')).toBeVisible();
	await b
		.getByTestId('emergency-item')
		.filter({ hasText: PRIVATE_ITEM })
		.click();
	await expect(b.getByTestId('item-detail')).toContainText(PRIVATE_ITEM);
	await designShot(b, 'Notfall-lesen');
	for (const id of [
		'edit',
		'trash',
		'item-share',
		'new-item',
		'attachment-add',
	])
		await expect(b.getByTestId(id)).toHaveCount(0);
	await expect(b.getByTestId('attachment-delete')).toHaveCount(0);
	// The attachment downloads, opened in B's browser.
	const download = b.waitForEvent('download');
	await b.getByTestId('attachment-download').click();
	const file = await download;
	expect(file.suggestedFilename()).toBe(FILE);
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- Playwright's download file
	expect(readFileSync(await file.path()).equals(FILE_CONTENT)).toBe(true);
	await shot(b, 'emergency-view');
});

test("A ends B's access: B's sync has no vault of A's any more and the attachment answers 404", async () => {
	const [attachment] = await query<{ id: string; itemId: string }>(
		'SELECT id, itemId FROM Attachment'
	);
	const path = `${MAIL_SERVER}/api/v1/items/${attachment.itemId}/attachments/${attachment.id}`;
	expect((await b.request.get(path)).status()).toBe(200);

	const seen = await seenMails();
	await openEmergency(a);
	await contact(a, GUEST).getByTestId('contact-more').click();
	await a.getByRole('menuitem', { name: 'End', exact: true }).click();
	await confirmDialog(a);
	await expect(contact(a, GUEST).getByTestId('contact-state')).toHaveText(
		'ended'
	);
	await expectMails(seen, [`${GUEST}: Emergency access ended`]);

	expect((await b.request.get(path)).status()).toBe(404);
	expect(await emergencyVaults(b)).toEqual([]);
	await b.goto(`${MAIL_SERVER}/`);
	await unlock(b, MASTER_PASSWORD);
	await expect(b.locator('[data-testid^="emergency-group-"]')).toHaveCount(0);
});

test("C takes over after the wait: the old master password no longer unlocks A, the new one does, and A's org needs its recovery", async () => {
	// The takeover kind warns, and names the org only A holds the key of.
	await openEmergency(a);
	await a.getByTestId('emergency-kind').selectOption('takeover');
	await expect(a.getByTestId('emergency-takeover-warning')).toBeVisible();
	await expect(a.getByTestId('emergency-sole-orgs')).toContainText(ORG);
	await a.getByTestId('emergency-email').fill(THIRD);
	await a.getByTestId('emergency-wait').fill('1');
	await a.getByTestId('emergency-invite-submit').click();
	await expect(contact(a, THIRD).getByTestId('contact-state')).toHaveText(
		'invited'
	);

	await openEmergency(c);
	await trusted(c).getByTestId('trusted-accept').click();
	await expect(trusted(c).getByTestId('trusted-state')).toHaveText(
		'accepted'
	);
	await openEmergency(a);
	await confirmKey(THIRD);
	await expect(contact(a, THIRD).getByTestId('contact-state')).toHaveText(
		'ready'
	);
	expect(
		await query<{ state: string }>(
			"SELECT state FROM UserKeyWrap WHERE type = 'emergency' AND emergencyContactId = ?",
			[await contactId(THIRD)]
		)
	).toEqual([{ state: 'sealed' }]);

	await openEmergency(c);
	await trusted(c).getByTestId('trusted-request').click();
	await expect(trusted(c).getByTestId('trusted-state')).toHaveText(
		'access requested'
	);
	await elapse(c, THIRD);

	// A fresh sign-in for the takeover: the twin server with mail signs in
	// verified addresses only, so it happens on the first server.
	await c.context().clearCookies();
	await c.goto('/login');
	await submitCredentials(c, THIRD, 'Sign in');
	await expect(c).toHaveURL(/\/unlock$/);
	const seen = await seenMails();
	await openEmergency(c);
	await trusted(c).getByTestId('trusted-takeover').click();
	const form = c.getByTestId('takeover-form');
	await form
		.getByLabel('New master password', { exact: true })
		.fill(NEW_MASTER_PASSWORD);
	await form.getByLabel('Repeat master password').fill(NEW_MASTER_PASSWORD);
	await form.getByText('I understand').click();
	await designShot(c, 'Konto-uebernehmen');
	await form.getByTestId('takeover-submit').click();
	await confirmDialog(c);
	await reauthIfAsked(c, c.getByTestId('emergency-takeover-done'));
	await expect(c.getByTestId('emergency-takeover-done')).toContainText(
		'login password'
	);
	await shot(c, 'emergency-takeover');
	await expectMails(seen, [
		`${ADMIN}: A new master password was set through emergency access`,
		`${THIRD}: A new master password was set through emergency access`,
	]);
	// C's own vault is untouched: same key, own item, no area of A's.
	await c.goto(`${MAIL_SERVER}/`);
	await unlock(c, MASTER_PASSWORD);
	await expect(row(c, OWN_ITEM_C)).toBeVisible();
	await expect(row(c, PRIVATE_ITEM)).toHaveCount(0);
	await expect(c.locator('[data-testid^="emergency-group-"]')).toHaveCount(0);

	// A's sessions are gone; the login password is still A's.
	await signIn(a, ADMIN);
	await submitUnlock(a, MASTER_PASSWORD);
	await expect(a.getByText('Wrong master password.')).toBeVisible();
	await unlock(a, NEW_MASTER_PASSWORD);
	// The account key stayed: the private item is there.
	await expect(row(a, PRIVATE_ITEM)).toBeVisible();
	const notice = a.getByTestId('org-recovery-needed');
	await expect(notice).toContainText(ORG);
	await expect(notice).toContainText(
		'no account recovery: ask for a new invitation'
	);
	await shot(a, 'emergency-org-recovery');
});

// Some changes want a fresh session (403 A-RA): the login password once,
// then the change runs again by itself.
async function reauthIfAsked(page: Page, done: Locator) {
	const field = page.getByLabel('Login password', { exact: true });
	await expect(done.or(field).first()).toBeVisible({ timeout: 60_000 });
	if (await field.isVisible()) {
		await pace();
		await field.fill(LOGIN_PASSWORD);
		await page
			.getByRole('button', { name: 'Confirm', exact: true })
			.click();
	}
	await expect(done).toBeVisible({ timeout: 60_000 });
}
