import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	ADMIN,
	MASTER_PASSWORD,
	quietStart,
	readCodesAndContinue,
	setMasterPassword,
	submitCredentials,
	submitUnlock,
	test,
	unlock,
	vaultLoaded,
} from './helpers';

// Screenshots for Phase 7: one per board of docs/design/boards.md that the
// app has a screen for, light and dark, at the board's size. Where the board
// files of the plan workspace are at hand, a render of the board itself goes
// next to them (`<Board>-board-<mode>.png`). Later tasks add their screens.
const OUT = 'test-results/design';
const DESIGN = resolve(process.cwd(), '../../.superpowers/sdd/design');
const FIXTURES = resolve(
	process.cwd(),
	'../../crates/core/tests/fixtures/import'
);
// Board frames other than 1440×900 (canvas.json).
const SIZES = new Map([
	['Sicherheit', { width: 1440, height: 1200 }],
	['Import', { width: 1440, height: 970 }],
]);
const sizeOf = (board: string) =>
	SIZES.get(board) ?? { width: 1440, height: 900 };

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	context = await browser.newContext();
	page = await context.newPage();
});
test.afterAll(() => context.close());

// The board's screen, light and dark (no reload: that would lock the vault);
// transitions finished, or a switch of the colour scheme shows half done.
async function shot(board: string) {
	await page.setViewportSize(sizeOf(board));
	for (const mode of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: mode });
		await page.screenshot({
			path: `${OUT}/${board}-${mode}.png`,
			animations: 'disabled',
		});
		await reference(board, mode);
	}
	await page.emulateMedia({ colorScheme: 'light' });
}

// The board file rendered on its own, offline: without the design tool's
// `support.js` and the web fonts, so only an approximation (system fonts,
// both states of a toggle hidden behind `sc-if` reduced to the shown one).
async function reference(board: string, mode: 'light' | 'dark') {
	const file = `${DESIGN}/${board}.dc.html`;
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- a board of the plan workspace
	if (!existsSync(file)) return;
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- a board of the plan workspace
	const html = readFileSync(file, 'utf8')
		.replace(/<script src="\.\/support\.js"><\/script>/, '')
		.replace(/<link[^>]*fonts\.googleapis[^>]*>/, '')
		.replaceAll('{{mode}}', mode)
		.replace(
			'</head>',
			'<style>sc-if[hint-placeholder-val="{{ false }}"]{display:none}</style></head>'
		);
	const board_ = await context.newPage();
	await board_.route('**/*', (route) => route.abort());
	await board_.setViewportSize(sizeOf(board));
	await board_.setContent(html);
	await board_.screenshot({ path: `${OUT}/${board}-board-${mode}.png` });
	await board_.close();
}

const navLink = (name: string) => page.getByRole('link', { name, exact: true });
async function back() {
	await page.goBack();
	await vaultLoaded(page);
}

test('setup, keys and the empty vault', async () => {
	await page.goto('/');
	await expect(page).toHaveURL(/\/setup$/);
	await shot('Einrichten');
	await submitCredentials(page, ADMIN, 'Create account');
	await expect(page).toHaveURL(/\/master-password$/);
	await shot('Master-Passwort');
	await setMasterPassword(page, MASTER_PASSWORD);
	await shot('Recovery-Codes');
	await readCodesAndContinue(page);
	await shot('Leerer-Tresor');
});

test('import, then the vault with items of every imported type', async () => {
	await navLink('Export and import').click();
	await expect(page.getByTestId('export-panel')).toBeVisible();
	await shot('Import');
	await page
		.locator('input[type=file]')
		.setInputFiles(`${FIXTURES}/bitwarden.json`);
	await page.getByTestId('import-start').click();
	await expect(page.getByTestId('import-done')).toBeVisible();
	await back();

	const open = async (title: string) => {
		await page
			.getByTestId('item-title')
			.getByText(title, { exact: true })
			.click();
		await expect(page.getByTestId('item-detail')).toBeVisible();
	};
	await open('Mail');
	await shot('Main');
	await shot('Tresor-dunkel');
	await open('Deploy key');
	await shot('Tresor-SSH');
	await open('Visa');
	await shot('Karte');
	await open('Me');
	await shot('Identitaet');
	await open('Memo');
	await shot('Notiz');
});

test('quick search with and without results', async () => {
	await page.keyboard.press('ControlOrMeta+k');
	const search = page.getByRole('dialog').getByPlaceholder('Search');
	await search.fill('Ma');
	await shot('Suche');
	await search.fill('zzzz');
	await shot('Suche-leer');
	await page.keyboard.press('Escape');
});

test('filters of the sidebar', async () => {
	await navLink('Shared with me').click();
	await shot('Geteilt');
	await navLink('Trash').click();
	await shot('Papierkorb');
	await page.getByTestId('folder-new').click();
	await page.getByTestId('folder-name').fill('Leer');
	await page.getByTestId('folder-submit').click();
	await page.getByRole('treeitem', { name: 'Leer' }).click();
	await shot('Ordner-leer');
	await navLink('All items').click();
});

test('the pages of the sidebar', async () => {
	for (const [link, board] of [
		['Security report', 'Sicherheit'],
		['Send', 'Send-leer'],
		['Emergency access', 'Notfallzugriff'],
		['Settings', 'Einstellungen'],
		['Administration', 'Verwaltung'],
		['Organisations', 'Organisationen'],
	]) {
		await navLink(link).click();
		await expect(page).not.toHaveURL(/\/$/);
		await page.waitForLoadState('networkidle');
		await shot(board);
		if (board !== 'Organisationen') await back();
	}
	await page.getByTestId('org-name').fill('Nordlicht GmbH');
	await page.getByTestId('org-create').click();
	await expect(page).toHaveURL(/\/orgs\/[^/]+$/);
	await page.waitForLoadState('networkidle');
	await shot('Organisation');
	await page.goBack();
	await back();
});

test('the frame at 360 px: the sidebar folds into a drawer', async () => {
	await page.setViewportSize({ width: 360, height: 780 });
	for (const mode of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: mode });
		await page.screenshot({
			path: `${OUT}/Rahmen-360-${mode}.png`,
			animations: 'disabled',
		});
		await page.getByRole('button', { name: 'Open navigation' }).click();
		await expect(page.getByRole('dialog')).toBeVisible();
		await page.screenshot({
			path: `${OUT}/Rahmen-360-offen-${mode}.png`,
			animations: 'disabled',
		});
		await page.keyboard.press('Escape');
		await expect(page.getByRole('dialog')).toHaveCount(0);
	}
	await page.emulateMedia({ colorScheme: 'light' });
});

test('lock, a wrong master password, sign out', async () => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.getByRole('button', { name: 'Lock' }).click();
	await expect(page).toHaveURL(/\/unlock$/);
	await shot('Entsperren');
	await submitUnlock(page, 'Wrong-Pw#0000000000');
	await expect(page.getByText('Wrong master password.')).toBeVisible();
	await shot('Falsches-Passwort');
	await unlock(page, MASTER_PASSWORD);
	await page.getByTestId('account-menu').click();
	await page.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect(page).toHaveURL(/\/login$/);
	await shot('Anmelden');
});
