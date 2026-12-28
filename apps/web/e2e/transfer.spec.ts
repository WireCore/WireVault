import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { text as streamText } from 'node:stream/consumers';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { pathOf, type Node } from '@wirevault/client/lib/tree';
import { uuidv7 } from '@wirevault/client/lib/uuid';
import { assertE2eDatabase, dumpAllRows } from './database';
import {
	ADMIN,
	GUEST,
	MASTER_PASSWORD,
	quietStart,
	begin,
	link,
	list,
	moveToTrash,
	generateSshKey,
	newItem,
	readCodesAndContinue,
	row,
	save,
	setMasterPassword,
	shot,
	submitCredentials,
	test,
	watchCsp,
} from './helpers';

// Export from one account, import into a fresh one, and the other formats.
const FOLDER = 'Exp-Folder-Marker';
const TAG = 'exp-tag-marker';
const TITLE = 'Exp-Login-Marker';
const USER_1 = 'exp-user-one-marker';
const USER_2 = 'exp-user-two-marker';
const PASSWORD = 'Exp-Item-Pw#5vK8nQ2x';
const TRASHED = 'Exp-Trashed-Marker';
const EXPORT_PASSWORD = 'Export-Pw#7nB4vQz9Wk2X';
const PPK_PASSPHRASE = 'Ppk-Pass#3rT6yU1i';
const FIXTURES = resolve(
	process.cwd(),
	'../../crates/core/tests/fixtures/import'
);

test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let adminContext: BrowserContext;
let admin: Page;
let guestContext: BrowserContext;
let guest: Page;
let exportFile = '';
const csp: string[] = [];

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	adminContext = await browser.newContext();
	admin = await adminContext.newPage();
	guestContext = await browser.newContext();
	guest = await guestContext.newPage();
	await watchCsp(admin, csp);
	await watchCsp(guest, csp);
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	await adminContext.close();
	await guestContext.close();
});

// The file picker is gone after an import: open the page again.
async function again(page: Page) {
	await link(page, 'All items').click();
	await toTransfer(page);
}

async function toTransfer(page: Page) {
	await link(page, 'Export and import').click();
	await expect(page.getByTestId('export-panel')).toBeVisible();
}

type Items = {
	vaults: { id: string; orgId: string | null; folders: Node[] }[];
	items: Map<string, { item: { title: string } }>;
	placeOf(id: string): string | null;
	placeItem(id: string, folderId: string): Promise<void>;
	changeFolders(
		id: string,
		change: (folders: Node[]) => Node[]
	): Promise<void>;
};
// The page has no controls for the folders of a vault: they are made and read
// in the store of the unlocked app.
const itemsStore = (page: Page) =>
	page.evaluateHandle(() => {
		const host = document.querySelector('#app') as unknown as {
			__vue_app__: {
				config: {
					globalProperties: { $pinia: { _s: Map<string, Items> } };
				};
			};
		};
		return host.__vue_app__.config.globalProperties.$pinia._s.get('items')!;
	});

/// Puts the item `itemId` of the private vault into a new folder there.
async function placeInNewFolder(page: Page, itemId: string, name: string) {
	const store = await itemsStore(page);
	await store.evaluate(
		async (items, { itemId, folder }) => {
			const { id } = items.vaults.find((v) => !v.orgId)!;
			await items.changeFolders(id, (list) => [...list, folder]);
			await items.placeItem(itemId, folder.id);
		},
		{ itemId, folder: { id: uuidv7(), parentId: null, name } }
	);
}

/// The folder paths of the private vault, and those of the items `title`.
async function foldersOf(page: Page, title: string) {
	const store = await itemsStore(page);
	const { folders, places } = await store.evaluate((items, title) => {
		const list = items.vaults.find((v) => !v.orgId)!.folders;
		return {
			// A plain copy: the state is reactive.
			folders: JSON.parse(JSON.stringify(list)) as Node[],
			places: [...items.items]
				.filter(([, i]) => i.item.title === title)
				.map(([id]) => items.placeOf(id)),
		};
	}, title);
	const path = (id: string | null) =>
		id &&
		pathOf(id, folders)
			.map((f) => f.name)
			.join('/');
	return {
		paths: folders.map((f) => path(f.id)),
		places: places.map(path),
	};
}

// Clicks `trigger` and returns the downloaded file's text.
async function downloaded(page: Page, trigger: () => Promise<void>) {
	const [file] = await Promise.all([
		page.waitForEvent('download'),
		trigger(),
	]);
	return { file, text: await streamText(await file.createReadStream()) };
}

async function importFile(page: Page, name: string, password?: string) {
	await page.locator('input[type=file]').setInputFiles(`${FIXTURES}/${name}`);
	if (typeof password === 'string') {
		await page.getByTestId('import-password').fill(password);
		await page.getByTestId('import-password-submit').click();
	}
}

async function runImport(page: Page) {
	await expect(page.getByTestId('import-preview')).toBeVisible();
	await page.getByTestId('import-start').click();
	await expect(page.getByTestId('import-done')).toBeVisible();
}

test('encrypted export holds items, trash, history, folder, tag and favorite', async () => {
	await admin.goto('/');
	await submitCredentials(admin, ADMIN, 'Create account');
	await setMasterPassword(admin, MASTER_PASSWORD);
	await readCodesAndContinue(admin);

	await newItem(admin, 'login', TITLE);
	await admin.getByTestId('value-username').fill(USER_1);
	await admin.getByTestId('value-password').fill(PASSWORD);
	await save(admin);
	// A second version for the history.
	await admin.getByTestId('edit').click();
	await admin.getByTestId('value-username').fill(USER_2);
	await save(admin);
	await admin.getByTestId('history').click();
	await expect(admin.getByTestId('history-version')).toHaveCount(1);
	await admin.keyboard.press('Escape');
	await placeInNewFolder(admin, admin.url().split('/').pop()!, FOLDER);
	await admin.getByTestId('item-favorite').click();
	await admin.getByPlaceholder('Add a tag').fill(TAG);
	await admin.getByPlaceholder('Add a tag').press('Enter');
	await expect(admin.getByTestId('item-favorite')).toHaveAttribute(
		'aria-pressed',
		'true'
	);

	await newItem(admin, 'note', TRASHED);
	await save(admin);
	await moveToTrash(admin);
	await expect(row(admin, TRASHED)).toHaveCount(0);

	await toTransfer(admin);
	await shot(admin, 'export');
	// A weak export password is refused.
	await admin.getByTestId('export-password').fill('short');
	await admin.getByTestId('export-password2').fill('short');
	await admin.getByTestId('export-encrypted').click();
	await expect(admin.getByTestId('export-error')).toBeVisible();

	await admin.getByTestId('export-password').fill(EXPORT_PASSWORD);
	await admin.getByTestId('export-password2').fill(EXPORT_PASSWORD);
	const { file, text } = await downloaded(admin, () =>
		admin.getByTestId('export-encrypted').click()
	);
	expect(file.suggestedFilename()).toMatch(
		/^wirevault-export-.*\.wvx\.json$/
	);
	exportFile = await file.path();
	// Encrypted: no marker in the file.
	for (const marker of [TITLE, USER_1, PASSWORD, FOLDER, TRASHED, TAG])
		expect(text).not.toContain(marker);
	expect(JSON.parse(text)).toMatchObject({ format: expect.any(String) });
});

test('CSV export warns first and is Bitwarden-shaped', async () => {
	await admin.getByTestId('export-csv').click();
	await expect(admin.getByTestId('csv-warning')).toBeVisible();
	await expect(admin.getByTestId('csv-confirm')).toBeDisabled();
	await admin
		.getByText('I understand that the file is not encrypted')
		.click();
	const { text } = await downloaded(admin, () =>
		admin.getByTestId('csv-confirm').click()
	);
	expect(text.split('\n')[0]).toContain(
		'login_uri,login_username,login_password'
	);
	expect(text).toContain(TITLE);
	expect(text).toContain(PASSWORD);
	expect(text).not.toContain(TRASHED);
});

test('import the encrypted export into a fresh account: everything is the same', async () => {
	await link(admin, 'All items').click();
	await admin.getByRole('link', { name: 'Administration' }).click();
	await admin.getByTestId('invite-form').getByRole('button').click();
	const invite = (
		await admin.getByText(/\/register\?invite=/).innerText()
	).trim();

	await guest.goto(invite);
	await submitCredentials(guest, GUEST, 'Create account');
	await setMasterPassword(guest, MASTER_PASSWORD);
	await readCodesAndContinue(guest);
	await toTransfer(guest);

	// A wrong password does not import.
	await guest.locator('input[type=file]').setInputFiles(exportFile);
	await guest.getByTestId('import-password').fill('Wrong-Pw#1a2b3c4d5e6f');
	await guest.getByTestId('import-password-submit').click();
	await expect(guest.getByTestId('import-error')).toBeVisible();
	await guest.getByTestId('import-password').fill(EXPORT_PASSWORD);
	await guest.getByTestId('import-password-submit').click();
	await shot(guest, 'import-preview');
	await runImport(guest);

	await link(guest, 'All items').click();
	await expect(row(guest, TITLE)).toBeVisible();
	await row(guest, TITLE).click();
	await expect(guest.getByTestId('field-username')).toContainText(USER_2);
	await expect(guest.getByTestId('item-favorite')).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await guest.getByTestId('history').click();
	await expect(guest.getByTestId('history-version')).toHaveCount(1);
	await guest.keyboard.press('Escape');

	expect(await foldersOf(guest, TITLE)).toEqual({
		paths: [FOLDER],
		places: [FOLDER],
	});
	await guest.getByRole('button', { name: 'Tags', exact: true }).click();
	await link(guest, TAG).click();
	await expect(row(guest, TITLE)).toBeVisible();
	await link(guest, 'All items').click();
	await link(guest, 'Trash').click();
	await expect(row(guest, TRASHED)).toBeVisible();
	await link(guest, 'All items').click();
	await expect(row(guest, TRASHED)).toHaveCount(0);
});

test('import a Bitwarden JSON, the protected one with a wrong and the right password, and a Chrome CSV', async () => {
	await toTransfer(guest);
	await importFile(guest, 'bitwarden.json');
	await expect(guest.getByTestId('import-preview')).toContainText('folder');
	await runImport(guest);
	await again(guest);

	// Protected export: the wrong password is refused, the right one imports.
	await importFile(guest, 'bitwarden-protected-pbkdf2.json', 'wrong');
	await expect(guest.getByTestId('import-error')).toContainText(
		'Wrong password, or the file is damaged.'
	);
	await guest.getByTestId('import-password').fill('pass');
	await guest.getByTestId('import-password-submit').click();
	await runImport(guest);
	await again(guest);

	await importFile(guest, 'chrome.csv');
	await runImport(guest);
	await again(guest);

	// A CSV with unknown columns goes through the mapping step.
	await importFile(guest, 'generic.csv');
	await expect(
		guest.getByText('Tell WireVault which column holds what.')
	).toBeVisible();
	await shot(guest, 'import-mapping');

	await link(guest, 'All items').click();
	for (const title of [/^Mail\b/, /^Example\b/])
		await expect(
			list(guest).getByRole('link', { name: title })
		).toBeVisible();
	const { paths, places } = await foldersOf(guest, 'Mail');
	expect(paths).toContain('Work');
	expect(places).toContain('Work');
	// Three files name it, the vault has it once.
	expect(new Set(paths).size).toBe(paths.length);
});

// The three KDBX fixtures hold the same entries; only the way in differs.
test('import a 1Password 1PUX: items, folders, files and the report', async () => {
	await begin(guest);
	await toTransfer(guest);
	await importFile(guest, 'onepux.1pux');
	await expect(guest.getByTestId('import-preview')).toContainText('folders');
	await runImport(guest);
	const report = guest.getByTestId('import-done');
	await expect(report).toContainText('15 items imported');
	await expect(report).toContainText('A passkey was not imported');
	await shot(guest, 'import-1pux-report');
	await link(guest, 'All items').click();
	const { paths, places } = await foldersOf(guest, 'Passport scan');
	expect(paths).toEqual(expect.arrayContaining(['Personal', 'Work']));
	expect(paths).toContain(places[0]);
	await row(guest, 'Passport scan').click();
	await expect(guest.getByTestId('attachment-name')).toHaveText(['scan.txt']);
});

test('import a KeePass KDBX 4 with a password: items, folders, an attachment and the report', async () => {
	await toTransfer(guest);
	await importFile(guest, 'kdbx4-aes-argon2d.kdbx');
	await expect(guest.getByTestId('import-keyfile')).toBeVisible();
	// A wrong password is refused and the page stays on the password step.
	await guest.getByTestId('import-password').fill('wrong');
	await guest.getByTestId('import-password-submit').click();
	await expect(guest.getByTestId('import-error')).toContainText(
		'Wrong password, or the file is damaged.'
	);
	await guest.getByTestId('import-password').fill('correct horse');
	await guest.getByTestId('import-password-submit').click();
	await runImport(guest);
	await expect(guest.getByTestId('import-done')).toContainText(
		'6 items imported'
	);
	await expect(guest.getByTestId('import-done')).toContainText(
		'A passkey was not imported'
	);
	await link(guest, 'All items').click();
	const { paths, places } = await foldersOf(guest, 'GitLab');
	expect(paths).toContain('Work');
	// One from this file, one from the 1PUX, both in a folder.
	expect(places).toHaveLength(2);
	expect(places).not.toContain(null);
	// The 1PUX has a GitLab login, too: its file is report.txt.
	await expect(row(guest, 'GitLab')).toHaveCount(2);
	const names: string[] = [];
	for (const i of [0, 1]) {
		await row(guest, 'GitLab').nth(i).click();
		await expect(guest.getByTestId('attachment-name')).toHaveCount(1);
		names.push(await guest.getByTestId('attachment-name').innerText());
	}
	expect(names.sort()).toEqual(['readme.txt', 'report.txt']);
});

test('import a KeePass KDBX 4 with a password and a key file', async () => {
	await toTransfer(guest);
	await importFile(guest, 'kdbx4-chacha20-argon2id-keyfile.kdbx');
	await guest.getByTestId('import-password').fill('correct horse');
	// Without the key file the file does not open.
	await guest.getByTestId('import-password-submit').click();
	await expect(guest.getByTestId('import-error')).toContainText(
		'Wrong password, or the file is damaged.'
	);
	await guest
		.getByTestId('import-keyfile')
		.setInputFiles(`${FIXTURES}/kdbx4-keyfile-v2.keyx`);
	await guest.getByTestId('import-password-submit').click();
	await runImport(guest);
	await expect(guest.getByTestId('import-done')).toContainText(
		'6 items imported'
	);
	await expect(guest.getByTestId('import-done')).toContainText(
		'A passkey was not imported'
	);
	await link(guest, 'All items').click();
	await expect(row(guest, 'GitLab')).toHaveCount(3);
});

test('SSH key: export as PPK v3 with a passphrase and upload it again', async () => {
	await begin(guest);
	await newItem(guest, 'sshKey', 'Ssh-Export-Marker');
	await generateSshKey(guest);
	await expect(guest.getByText(/Fingerprint: SHA256:/)).toBeVisible();
	await save(guest);
	const fingerprint = /SHA256:\S+/.exec(
		await guest.getByTestId('field-key').innerText()
	)![0];

	await guest.getByTestId('ssh-export').click();
	await guest.getByTestId('ssh-export-format').selectOption('ppk3');
	await guest.getByTestId('ssh-export-passphrase').fill(PPK_PASSPHRASE);
	await guest.getByTestId('ssh-export-passphrase2').fill(PPK_PASSPHRASE);
	await shot(guest, 'ssh-export');
	const { file, text } = await downloaded(guest, async () => {
		await guest.getByTestId('ssh-export-private').click();
		await guest
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Export private key' })
			.click();
	});
	expect(file.suggestedFilename()).toMatch(/\.ppk$/);
	expect(text).toContain('PuTTY-User-Key-File-3: ssh-ed25519');
	expect(text).toContain('Encryption: aes256-cbc');

	await newItem(guest, 'sshKey', 'Ssh-Reimport-Marker');
	await guest.locator('input[type=file]').setInputFiles(await file.path());
	await guest.getByTestId('ssh-passphrase').fill(PPK_PASSPHRASE);
	await guest.getByTestId('ssh-import').click();
	await expect(guest.getByText(`Fingerprint: ${fingerprint}`)).toBeVisible();
});

test('zero knowledge: no marker of the export, the import or the SSH key reaches the database', async () => {
	const dump = await dumpAllRows();
	expect(dump).toContain(GUEST);
	expect(dump).toContain('wv1.xc20p.');
	for (const marker of [
		TITLE,
		USER_1,
		USER_2,
		PASSWORD,
		FOLDER,
		TAG,
		TRASHED,
		EXPORT_PASSWORD,
		PPK_PASSPHRASE,
		'Ssh-Export-Marker',
		'Ssh-Reimport-Marker',
		'mail.example.com',
		'me@example.com',
		'JBSWY3DPEHPK3PXP',
		'untitled.example.org',
		'Servers',
		'BEGIN OPENSSH',
		'ssh-ed25519',
		MASTER_PASSWORD,
	])
		expect(dump).not.toContain(marker);
});
