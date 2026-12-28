import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { dumpAllRows, assertE2eDatabase } from './database';
import {
	ADMIN,
	MASTER_PASSWORD,
	begin,
	link,
	moveToTrash,
	generateSshKey,
	newItem,
	quietStart,
	readCodesAndContinue,
	reopen,
	row,
	save,
	setMasterPassword,
	shot,
	submitCredentials,
	test,
	unlock,
	watchCsp,
	newFolder,
	privateVault,
	treeNode,
	openPage,
	openHistory,
} from './helpers';

// Plaintext markers: none of them may reach the database.
const TITLE = 'Zebra-Marker-Login';
const USERNAME = 'alice-marker-user';
const USERNAME_B = 'bob-marker-user';
const NOTE = 'note-marker-text';
const FOLDER = 'Folder-Marker';
const TAG = 'tag-marker';
// Passwords of the security report. The leaked one has a range file in
// e2e/fixtures/hibp/ (prefix AF61D); the other two have one without a match.
const LEAKED_PASSWORD = 'Xk9#mQ2$vL7wRt4Zb';
const WEAK_PASSWORD = 'qwerty123';
const REUSED_PASSWORD = 'Reuse-Pw#9xQ2mLk7Zt';

const PIXEL = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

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
	quietStart();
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
	await moveToTrash(page);
	await expect(row(page, 'Trash-Me')).toHaveCount(0);
	await link(page, 'Trash').click();
	await row(page, 'Trash-Me').click();
	await shot(page, 'trash');
	await page.getByTestId('restore').click();
	await expect(row(page, 'Trash-Me')).toHaveCount(0);
	await link(page, 'All items').click();
	await expect(row(page, 'Trash-Me')).toBeVisible();

	await row(page, 'Trash-Me').click();
	await moveToTrash(page);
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
	await openHistory(page);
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
	await privateVault(page).click();
	await newFolder(page, FOLDER);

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
	await link(page, 'All items').click();
	await page.getByTestId('filter-type').click();
	await page.getByRole('button', { name: TAG, exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(row(page, TITLE)).toBeVisible();
	await expect(row(page, 'Plain-Item')).toHaveCount(0);
	await page.getByTestId('filter-tag-clear').click();
	await treeNode(page, FOLDER).click();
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
	await generateSshKey(page);
	await expect(page.getByTestId('field-ssh-fingerprint')).toContainText(
		'SHA256:'
	);
	await expect(page.getByTestId('field-ssh-publicKey')).toContainText(
		'ssh-ed25519'
	);
	// A picture of the entry's own, stored with it.
	await page.getByTestId('item-icon-file').setInputFiles({
		name: 'icon.png',
		mimeType: 'image/png',
		buffer: PIXEL,
	});
	await expect(page.getByTestId('item-icon-remove')).toBeVisible();
	await save(page);
	await expect(
		page.getByTestId('item-detail').locator('img[src^="data:image/"]')
	).toBeVisible();
	await expect(page.getByTestId('field-key')).toContainText('ssh-ed25519');
	await expect(page.getByTestId('field-key')).toContainText('SHA256:');
	const secret = page.getByTestId('field-key-privateKey');
	await expect(secret).toBeVisible();
	await expect(secret).not.toContainText('BEGIN OPENSSH');
	await shot(page, 'ssh-key');
});

test('totp field shows a 6-digit code', async () => {
	await begin(page);
	await newItem(page, 'login', 'Totp-Login');
	await page.getByTestId('value-totp').fill('JBSWY3DPEHPK3PXP');
	await expect(page.getByTestId('totp-preview')).toHaveText(/^\d{6}$/);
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
	await row(page, TITLE).click();
	await page.getByRole('button', { name: 'Lock' }).click();
	await expect(page).toHaveURL(/\/unlock$/);
	expect(await page.content()).not.toContain(TITLE);
});

test('security report lists a leaked, a weak and a reused password', async () => {
	await begin(page);
	for (const [title, pw] of [
		['Leaky-Login', LEAKED_PASSWORD],
		['Weak-Login', WEAK_PASSWORD],
		['Reuse-A', REUSED_PASSWORD],
		['Reuse-B', REUSED_PASSWORD],
	]) {
		await newItem(page, 'login', title);
		await page.getByTestId('value-password').fill(pw);
		await save(page);
	}
	await openPage(page, 'Security report');
	await expect(page.getByTestId('count-leaked')).toHaveText('1');
	const inList = (id: string, title: string) =>
		page.getByTestId(id).getByRole('listitem').filter({ hasText: title });
	await expect(inList('list-leaked', 'Leaky-Login')).toContainText('4242');
	await expect(inList('list-weak', 'Weak-Login')).toBeVisible();
	await expect(inList('list-weak', 'Reuse-A')).toHaveCount(0);
	await expect(inList('list-reused', 'Reuse-A')).toBeVisible();
	await expect(inList('list-reused', 'Reuse-B')).toBeVisible();
	await expect(inList('list-reused', 'Weak-Login')).toHaveCount(0);
	await shot(page, 'health');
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
		'Leaky-Login',
		'Weak-Login',
		'Reuse-A',
		LEAKED_PASSWORD,
		WEAK_PASSWORD,
		REUSED_PASSWORD,
		MASTER_PASSWORD,
	])
		expect(dump).not.toContain(marker);
});

test('no CSP violations on any vault page', async () => {
	await begin(page);
	await row(page, TITLE).click();
	await openHistory(page);
	await expect(page.getByTestId('history-version').first()).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByTestId('edit').click();
	await page.getByTestId('generate-password').click();
	await expect(page.getByTestId('gen-value')).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByTestId('cancel').click();
	await link(page, 'Trash').click();
	await openPage(page, 'Settings');
	await page.getByRole('link', { name: 'Master password' }).click();
	await expect(page.getByTestId('master-form')).toBeVisible();
	await link(page, 'All items').click();
	await page.setViewportSize({ width: 390, height: 844 });
	await shot(page, 'vault-list-mobile');
	expect(csp).toEqual([]);
});
