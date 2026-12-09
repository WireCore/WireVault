import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { dumpAllRows, assertE2eDatabase } from './database';
import {
	ADMIN,
	MASTER_PASSWORD,
	authTimes,
	readCodesAndContinue,
	setMasterPassword,
	shot,
	submitCredentials,
	test,
	unlock,
	watchCsp,
} from './helpers';

// Plaintext markers: none of them may reach the database.
const TITLE = 'Zebra-Marker-Login';
const USERNAME = 'alice-marker-user';
const USERNAME_B = 'bob-marker-user';
const NOTE = 'note-marker-text';
const FOLDER = 'Folder-Marker';
const TAG = 'tag-marker';

test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

let password = '';
// One browser context for the whole file, so it signs in once (the server
// limits sign-ins) and every test starts from a locked vault by a page load.
let context: BrowserContext;
let page: Page;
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

const list = (page: Page) => page.getByRole('list', { name: 'Items' });
const row = (page: Page, title: string) =>
	list(page).getByRole('link', { name: title });
// A reload locks the vault: the key lives in memory only.
async function reopen(page: Page) {
	await page.reload();
	await unlock(page, MASTER_PASSWORD);
	await expect(page.getByTestId('new-item')).toBeVisible();
}
// A page load locks the vault; the session cookie stays.
async function begin(page: Page) {
	await page.goto('/');
	await unlock(page, MASTER_PASSWORD);
	await expect(page.getByTestId('new-item')).toBeVisible();
}
async function newItem(page: Page, type: string, title: string) {
	await page.getByTestId('new-item').selectOption(type);
	await page.getByTestId('title').fill(title);
}
async function save(page: Page) {
	await page.getByTestId('save').click();
	await expect(page.getByTestId('item-detail')).toBeVisible();
}
const link = (page: Page, name: string) =>
	page.getByRole('link', { name, exact: true });

test('first unlock creates the private vault; login item with generated password survives reload + unlock', async () => {
	await page.goto('/');
	await expect(page).toHaveURL(/\/setup$/);
	await submitCredentials(page, ADMIN, 'Create account');
	await setMasterPassword(page, MASTER_PASSWORD);
	await readCodesAndContinue(page);
	await expect(page.getByTestId('new-item')).toBeVisible();
	await shot(page, 'vault-list-empty');

	await newItem(page, 'login', TITLE);
	await page.getByTestId('value-username').fill(USERNAME);
	await page.getByTestId('generate-password').click();
	password = (await page.getByTestId('gen-value').innerText()).trim();
	expect(password.length).toBe(20);
	await shot(page, 'generator');
	await page.getByTestId('gen-apply').click();
	await page.getByTestId('value-notes').fill(NOTE);
	await shot(page, 'item-editor');
	await save(page);
	await expect(row(page, TITLE)).toBeVisible();
	await shot(page, 'item-detail');

	await reopen(page);
	await row(page, TITLE).click();
	await expect(page.getByTestId('field-username')).toContainText(USERNAME);
	await page
		.getByTestId('field-password')
		.getByRole('button', { name: 'Show' })
		.click();
	await expect(page.getByTestId('field-password')).toContainText(password);
	await expect(page.getByTestId('field-notes')).toContainText(NOTE);
});

test('edit in two tabs: second save merges, both changes present', async () => {
	await begin(page);
	const other = await context.newPage();
	const otherCsp: string[] = [];
	await watchCsp(other, otherCsp);
	await other.goto('/');
	await unlock(other, MASTER_PASSWORD);
	await row(page, TITLE).click();
	await row(other, TITLE).click();

	await page.getByTestId('edit').click();
	await other.getByTestId('edit').click();
	await page.getByTestId('value-username').fill(USERNAME_B);
	await other.getByTestId('value-notes').fill(`${NOTE}-two`);
	await save(page);
	// The second save meets a newer revision (409) and merges.
	await save(other);
	expect(otherCsp).toEqual([]);
	await other.close();

	await reopen(page);
	await row(page, TITLE).click();
	await expect(page.getByTestId('field-username')).toContainText(USERNAME_B);
	await expect(page.getByTestId('field-notes')).toContainText(`${NOTE}-two`);
});

test('trash, restore, purge; history restore', async () => {
	await begin(page);
	await newItem(page, 'note', 'Trash-Me');
	await save(page);
	await link(page, 'Trash').click();
	await expect(row(page, 'Trash-Me')).toHaveCount(0);
	await link(page, 'All items').click();

	await row(page, 'Trash-Me').click();
	await page.getByTestId('trash').click();
	await expect(row(page, 'Trash-Me')).toHaveCount(0);
	await link(page, 'Trash').click();
	await row(page, 'Trash-Me').click();
	await shot(page, 'trash');
	await page.getByTestId('restore').click();
	await expect(row(page, 'Trash-Me')).toHaveCount(0);
	await link(page, 'All items').click();
	await expect(row(page, 'Trash-Me')).toBeVisible();

	await row(page, 'Trash-Me').click();
	await page.getByTestId('trash').click();
	await link(page, 'Trash').click();
	await row(page, 'Trash-Me').click();
	await page.getByTestId('purge').click();
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Delete permanently' })
		.click();
	await expect(row(page, 'Trash-Me')).toHaveCount(0);
	await link(page, 'All items').click();
	await expect(row(page, 'Trash-Me')).toHaveCount(0);

	// History: the first version has the first username again after a restore.
	await row(page, TITLE).click();
	await page.getByTestId('history').click();
	const versions = page.getByTestId('history-version');
	await expect(versions).toHaveCount(2);
	await versions.last().click();
	await expect(page.getByTestId('diff-username')).toBeVisible();
	await shot(page, 'history');
	await page.getByTestId('history-restore').click();
	await expect(page.getByTestId('field-username')).toContainText(USERNAME);
	await expect(page.getByTestId('field-username')).not.toContainText(
		USERNAME_B
	);
});

test('folder, tag and favorite filters', async () => {
	await begin(page);
	await page.getByTestId('folder-new').click();
	await page.getByTestId('folder-name').fill(FOLDER);
	await page.getByTestId('folder-submit').click();
	await expect(page.getByRole('treeitem', { name: FOLDER })).toBeVisible();

	await newItem(page, 'note', 'Plain-Item');
	await save(page);
	await row(page, TITLE).click();
	await page.getByTestId('item-folder').selectOption({ label: FOLDER });
	await page.getByTestId('item-favorite').click();
	await expect(page.getByTestId('item-favorite')).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await page.getByPlaceholder('Add a tag').fill(TAG);
	await page.getByPlaceholder('Add a tag').press('Enter');

	await link(page, 'Favorites').click();
	await expect(row(page, TITLE)).toBeVisible();
	await expect(row(page, 'Plain-Item')).toHaveCount(0);
	await page.getByRole('button', { name: 'Tags', exact: true }).click();
	await link(page, TAG).click();
	await expect(row(page, TITLE)).toBeVisible();
	await expect(row(page, 'Plain-Item')).toHaveCount(0);
	await page.getByRole('treeitem', { name: FOLDER }).click();
	await expect(row(page, TITLE)).toBeVisible();
	await expect(row(page, 'Plain-Item')).toHaveCount(0);
	await link(page, 'All items').click();
	await expect(row(page, 'Plain-Item')).toBeVisible();
	await shot(page, 'vault-list');

	// Organization survives a reload.
	await reopen(page);
	await link(page, 'Favorites').click();
	await expect(row(page, TITLE)).toBeVisible();
});

test('ssh key generate (ed25519) shows a SHA256 fingerprint', async () => {
	await begin(page);
	await newItem(page, 'sshKey', 'Deploy-Key');
	await page.getByTestId('ssh-generate').click();
	await expect(page.getByText(/Fingerprint: SHA256:/)).toBeVisible();
	await save(page);
	await expect(page.getByTestId('field-key')).toContainText('ssh-ed25519');
	await expect(page.getByTestId('field-key')).toContainText('SHA256:');
	await shot(page, 'ssh-key');
});

test('totp field shows a 6-digit code', async () => {
	await begin(page);
	await newItem(page, 'login', 'Totp-Login');
	await page.getByTestId('value-totp').fill('JBSWY3DPEHPK3PXP');
	await expect(
		page.getByTestId('item-editor').locator('p.font-mono')
	).toHaveText(/^\d{6}$/);
	await save(page);
	await expect(
		page.getByTestId('field-totp').locator('span.font-mono')
	).toHaveText(/^\d{6}$/);
});

test('lock clears the DOM: no item title or field value remains', async () => {
	await begin(page);
	await row(page, TITLE).click();
	await page.getByTestId('edit').click();
	// An unsaved edit must not hold the lock back.
	await page.getByTestId('value-username').fill('unsaved-marker-user');
	await expect(page.getByTestId('item-editor')).toBeVisible();
	await page.getByRole('button', { name: 'Lock' }).click();
	await expect(page).toHaveURL(/\/unlock$/);
	const html = await page.content();
	const values = await page
		.locator('input, textarea')
		.evaluateAll((els) =>
			els.map((e) => (e as HTMLInputElement).value).join(' ')
		);
	for (const secret of [
		TITLE,
		USERNAME,
		USERNAME_B,
		NOTE,
		password,
		'unsaved-marker-user',
		'Plain-Item',
		FOLDER,
		TAG,
	])
		expect(html + values).not.toContain(secret);

	// Lock from the detail view, too.
	await unlock(page, MASTER_PASSWORD);
	await expect(page.getByTestId('new-item')).toBeVisible();
	await row(page, TITLE).click();
	await page.getByRole('button', { name: 'Lock' }).click();
	await expect(page).toHaveURL(/\/unlock$/);
	expect(await page.content()).not.toContain(TITLE);
});

test('zero knowledge: dumpAllRows() contains none of the plaintext markers (title, username, password, folder name, tag, note)', async () => {
	const dump = await dumpAllRows();
	// The dump works: it holds the account.
	expect(dump).toContain(ADMIN);
	// Ciphertext of an item and of the vault grant is really there.
	expect(dump).toContain('wv1.xc20p.');
	expect(dump).toContain('wv1.x25519-xc20p.');
	for (const marker of [
		TITLE,
		USERNAME,
		USERNAME_B,
		password,
		FOLDER,
		TAG,
		NOTE,
		'Plain-Item',
		'Deploy-Key',
		'Trash-Me',
		'JBSWY3DPEHPK3PXP',
		MASTER_PASSWORD,
	])
		expect(dump).not.toContain(marker);
});

test('no CSP violations on any vault page', async () => {
	await begin(page);
	await row(page, TITLE).click();
	await page.getByTestId('history').click();
	await expect(page.getByTestId('history-version').first()).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByTestId('edit').click();
	await page.getByTestId('generate-password').click();
	await expect(page.getByTestId('gen-value')).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByTestId('cancel').click();
	await link(page, 'Trash').click();
	await page.getByRole('link', { name: 'Settings' }).click();
	await expect(page.getByTestId('master-form')).toBeVisible();
	await page.getByRole('button', { name: 'Back' }).click();
	await page.setViewportSize({ width: 390, height: 844 });
	await shot(page, 'vault-list-mobile');
	expect(csp).toEqual([]);
});
