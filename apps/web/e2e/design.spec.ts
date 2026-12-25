import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	ADMIN,
	freshTotp,
	LOGIN_PASSWORD,
	MASTER_PASSWORD,
	pace,
	quietStart,
	test,
	vaultLoaded,
} from './helpers';

// Screenshots for Phase 7: one per board of docs/design/boards.md that the
// app has a screen for, light and dark, at the board's size. Where the board
// files of the plan workspace are at hand, a render of the board itself goes
// next to them (`<Board>-board-<mode>.png`). In German, like the boards (the
// app follows the browser's language); the helpers of the other specs speak
// English, so the steps are written out here. Later tasks add their screens.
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
	['SSH-anlegen', { width: 1440, height: 920 }],
	['Typ-Editor', { width: 1440, height: 960 }],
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
	context = await browser.newContext({ locale: 'de-DE' });
	page = await context.newPage();
});
test.afterAll(() => context.close());

// The board's screen, light and dark (no reload: that would lock the vault);
// transitions finished, or a switch of the colour scheme shows half done.
async function shot(
	board: string,
	modes: readonly ('light' | 'dark')[] = ['light', 'dark'],
	target: Page = page
) {
	await target.setViewportSize(sizeOf(board));
	for (const mode of modes) {
		await target.emulateMedia({ colorScheme: mode });
		await target.screenshot({
			path: `${OUT}/${board}-${mode}.png`,
			animations: 'disabled',
		});
		await reference(board, mode);
	}
	await target.emulateMedia({ colorScheme: 'light' });
}

// The elements that reach past the window, for the message of a failure.
const overflow = (target: Page) =>
	target.evaluate(() =>
		[...document.querySelectorAll('body *')]
			.filter(
				(e) =>
					e.getBoundingClientRect().right > window.innerWidth + 1 &&
					// A table in its own scroller is clipped, not an overflow.
					!e.parentElement?.closest('.overflow-x-auto')
			)
			.slice(0, 6)
			.map(
				(e) =>
					`${e.tagName}.${String(e.className).slice(0, 60)}[${e.getAttribute('data-testid') ?? ''}]`
			)
	);
// True when nothing is wider than the window, else the offenders.
const fits = async (target: Page = page) =>
	(await target.evaluate(
		() => document.documentElement.scrollWidth <= window.innerWidth
	)) || (await overflow(target));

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

// Past the guards and the first load: the heading of the screen is there.
const ready = () =>
	expect(page.getByRole('heading', { level: 1 })).toBeVisible();
const navLink = (name: string) => page.getByRole('link', { name, exact: true });
async function unlock(password: string) {
	await page.getByLabel('Master-Passwort', { exact: true }).fill(password);
	await page.getByRole('button', { name: 'Entsperren' }).click();
}
async function back() {
	await page.goBack();
	await vaultLoaded(page);
}

test('setup, keys and the empty vault', async () => {
	await page.goto('/');
	await expect(page).toHaveURL(/\/setup$/);
	await shot('Einrichten');
	await pace();
	await page.getByLabel('E-Mail').fill(ADMIN);
	await page
		.getByLabel('Login-Passwort', { exact: true })
		.fill(LOGIN_PASSWORD);
	await page.getByRole('button', { name: 'Konto anlegen' }).click();
	await expect(page).toHaveURL(/\/master-password$/);
	await shot('Master-Passwort');
	await page
		.getByLabel('Master-Passwort', { exact: true })
		.fill(MASTER_PASSWORD);
	await page.getByLabel('Master-Passwort wiederholen').fill(MASTER_PASSWORD);
	await page.getByRole('button', { name: 'Weiter' }).click();
	await expect(page).toHaveURL(/\/recovery-codes$/);
	await shot('Recovery-Codes');
	await page.getByText('Ich habe die Codes sicher aufbewahrt').click();
	await page.getByRole('button', { name: 'Tresor öffnen' }).click();
	await vaultLoaded(page);
	await shot('Leerer-Tresor');

	// Three healthy logins (two of them a pair for the duplicates page).
	for (const [title, user, url, password] of [
		[
			'Stromanbieter',
			'jona.beck',
			'stromanbieter.example',
			'Gx7!pQ2v-Lm9#Zr4kT',
		],
		['Nextcloud', 'jona', 'cloud.example', 'Hw3$nB8c-Vd5&Ye1sU'],
		['Nextcloud alt', 'jona', 'cloud.example', 'Kq6%mF4t-Xa2*Pj9rD'],
	]) {
		await page.getByTestId('new-item').click();
		await page.getByTestId('type-login').click();
		await page.getByTestId('title').fill(title);
		await page.getByTestId('value-username').fill(user);
		await page.getByTestId('value-url').fill(url);
		await page.getByTestId('value-password').fill(password);
		await page.getByTestId('save').click();
		await expect(page.getByTestId('item-detail')).toBeVisible();
	}
	// Healthy passwords only: the report without findings. The E2E server has
	// no leak check upstream, so the range query is answered with "no hits";
	// else the report says the passwords could not be checked.
	await page.route('**/api/v1/breach/range/*', (route) =>
		route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
	);
	await navLink('Sicherheitsbericht').click();
	await expect(page.getByTestId('health-clean')).toBeVisible();
	await expect(page.getByTestId('health-unchecked')).toHaveCount(0);
	await shot('Sicherheit-gut');
	await page.unroute('**/api/v1/breach/range/*');
	await navLink('Duplikate').click();
	await expect(page.getByTestId('duplicate-group')).toBeVisible();
	await shot('Duplikate');
	await navLink('Alle Einträge').click();
	await vaultLoaded(page);
});

test('import, then the vault with items of every imported type', async () => {
	await navLink('Export und Import').click();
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
	// The same screen; its board is the dark one.
	await shot('Tresor-dunkel', ['dark']);
	await open('Deploy key');
	await shot('Tresor-SSH');
	await open('Visa');
	await shot('Karte');
	await open('Me');
	await shot('Identitaet');
	await open('Memo');
	await shot('Notiz');
});

test('new entries, the editor, history and the key export', async () => {
	const open = async (title: string) => {
		await page
			.getByTestId('item-title')
			.getByText(title, { exact: true })
			.click();
		await expect(page.getByTestId('item-detail')).toBeVisible();
	};
	// The type chooser, then an empty editor of each board's type.
	await page.getByTestId('new-item').click();
	await expect(page.getByTestId('type-chooser')).toBeVisible();
	await shot('Typauswahl');
	await page.getByTestId('type-login').click();
	await expect(page.getByTestId('item-editor')).toBeVisible();
	await shot('Eintrag-neu');
	await page.getByTestId('generate-password').click();
	await expect(page.getByTestId('gen-value')).toBeVisible();
	await shot('Generator');
	await page.keyboard.press('Escape');
	await page.getByTestId('cancel').click();
	for (const [type, board] of [
		['note', 'Notiz-neu'],
		['card', 'Karte-neu'],
		['identity', 'Identitaet-neu'],
		['apiCredential', 'API-neu'],
		['server', 'Netzwerk-neu'],
		['license', 'Lizenz-neu'],
		['sshKey', 'SSH-anlegen'],
	] as const) {
		await page.getByTestId('new-item').click();
		await page.getByTestId(`type-${type}`).click();
		await expect(page.getByTestId('item-editor')).toBeVisible();
		if (board === 'Netzwerk-neu') {
			// The required marks show on a template; saving empty shows the error.
			await page.getByTestId('title').fill('router-01');
		}
		if (board === 'SSH-anlegen') {
			await page.getByTestId('title').fill('backup-01');
			await page
				.getByTestId('ssh-paste')
				.fill(
					[
						'PuTTY-User-Key-File-3: ssh-ed25519',
						'Encryption: aes256-cbc',
					].join('\n')
				);
		}
		await shot(board);
		await page.getByTestId('cancel').click();
		// A draft with a title asks first.
		const sure = page.getByRole('alertdialog');
		if (await sure.isVisible().catch(() => false))
			await sure.getByRole('button', { name: 'Verwerfen' }).click();
		await expect(page.getByTestId('item-editor')).toHaveCount(0);
	}

	// An API credential, saved, for its detail board.
	await page.getByTestId('new-item').click();
	await page.getByTestId('type-apiCredential').click();
	await page.getByTestId('title').fill('Registry-Token CI');
	await page.getByTestId('value-token').fill('wv-registry-token-0123456789');
	await page.getByTestId('save').click();
	await expect(page.getByTestId('item-detail')).toBeVisible();
	await shot('API-Zugang');

	// The editor of a login, the question when leaving it, then history.
	await open('Mail');
	await page.getByTestId('edit').click();
	await expect(page.getByTestId('item-editor')).toBeVisible();
	await shot('Eintrag-bearbeiten');
	await page.getByTestId('value-notes').fill('Konto der Familie.');
	await page.getByTestId('cancel').click();
	await expect(page.getByRole('alertdialog')).toBeVisible();
	await shot('Ungespeichert');
	await page.getByRole('button', { name: 'Weiter bearbeiten' }).click();
	await page.getByTestId('save').click();
	await expect(page.getByTestId('item-detail')).toBeVisible();
	await page.getByTestId('history').click();
	await page.getByTestId('history-version').first().click();
	await expect(page.getByTestId('history-restore')).toBeEnabled();
	await shot('Verlauf');
	await page.keyboard.press('Escape');

	await open('Deploy key');
	await page.getByTestId('ssh-export').click();
	await expect(page.getByTestId('ssh-export-private')).toBeVisible();
	await shot('SSH-exportieren');
	await page.keyboard.press('Escape');

	// Own types live in the settings.
	await navLink('Einstellungen').click();
	await navLink('Eigene Typen').click();
	await page.getByTestId('template-new').click();
	await page.getByTestId('template-name').fill('Netzwerkgerät');
	await page.getByTestId('add-field-main').click();
	await shot('Typ-Editor');
	await page.getByTestId('template-cancel').click();
	await navLink('Alle Einträge').click();
	await vaultLoaded(page);
});

// eslint-disable-next-line security/detect-non-literal-fs-filename -- a key this test made
const readTmp = (path: string) => readFileSync(path, 'utf8');

// The types of Phase 6 have no board of their own: they get the design of
// the nearest one (the editor of Netzwerk-neu, the detail of API-Zugang).
test('database, WLAN with QR, certificate, kubeconfig, SSH certificate, attachment', async () => {
	const fill = async (values: Record<string, string>) => {
		for (const [field, value] of Object.entries(values))
			await page.getByTestId(`value-${field}`).fill(value);
	};
	const create = async (
		type: string,
		title: string,
		board: string,
		values: Record<string, string>
	) => {
		await page.getByTestId('new-item').click();
		await page.getByTestId(`type-${type}`).click();
		await page.getByTestId('title').fill(title);
		await fill(values);
		await shot(`${board}-neu`);
		await page.getByTestId('save').click();
		await expect(page.getByTestId('item-detail')).toBeVisible();
	};
	await create('database', 'Kundendatenbank', 'Datenbank', {
		host: 'db-01.nordlicht.example',
		port: '5432',
		database: 'kunden',
		username: 'app',
		password: 'Anker-Moos-41-Kran',
		connectionUrl: 'postgres://app@db-01.nordlicht.example/kunden',
	});
	await shot('Datenbank-detail');
	await create('wifi', 'WLAN Büro', 'WLAN', {
		ssid: 'nordlicht-gast',
		password: 'Lotse-Fjord-77-Wolke',
		security: 'WPA',
	});
	await page.getByTestId('wifi-qr-toggle').click();
	await expect(page.getByRole('img', { name: /QR/ })).toBeVisible();
	await shot('WLAN-detail');
	await create('certificate', 'Intranet-Zertifikat', 'Zertifikat', {
		certificate:
			'-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
		privateKey:
			'-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----',
	});
	await shot('Zertifikat-detail');
	await create('kubeconfig', 'Cluster Nord', 'Kubeconfig', {
		context: 'nord-prod',
		kubeconfig: 'apiVersion: v1\nkind: Config\n',
	});
	await shot('Kubeconfig-detail');

	// An attachment on the same item.
	await page.getByTestId('attachment-input').setInputFiles({
		name: 'cluster.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('Notizen zum Cluster'),
	});
	await expect(page.getByTestId('attachment')).toBeVisible();
	await shot('Anhang-detail');

	// An SSH key with a certificate from a throwaway CA.
	const dir = mkdtempSync(`${tmpdir()}/wv-ssh-`);
	for (const name of ['ca', 'key'])
		execFileSync('ssh-keygen', [
			'-q',
			'-t',
			'ed25519',
			'-N',
			'',
			'-f',
			`${dir}/${name}`,
		]);
	execFileSync('ssh-keygen', [
		'-q',
		'-s',
		`${dir}/ca`,
		'-I',
		'jona',
		'-n',
		'jona',
		'-V',
		'+52w',
		`${dir}/key.pub`,
	]);
	await page.getByTestId('new-item').click();
	await page.getByTestId('type-sshKey').click();
	await page.getByTestId('title').fill('web-01 Deploy');
	await page.getByTestId('ssh-paste').fill(readTmp(`${dir}/key`));
	await page.getByTestId('ssh-import').click();
	await page
		.getByTestId('ssh-certificate-input')
		.fill(readTmp(`${dir}/key-cert.pub`));
	await expect(page.getByTestId('ssh-certificate-status')).toBeVisible();
	await shot('SSH-Zertifikat-neu');
	await page.getByTestId('save').click();
	await expect(page.getByTestId('item-detail')).toBeVisible();
	await shot('SSH-Zertifikat-detail');
});

// 360 px: the chooser and the editor stay inside the window.
test('the type chooser and the editor at 360 px', async () => {
	await page.setViewportSize({ width: 360, height: 780 });
	await page.getByTestId('new-item').click();
	await expect(page.getByTestId('type-chooser')).toBeVisible();
	const box = await page.getByRole('dialog').boundingBox();
	expect(box!.x).toBeGreaterThanOrEqual(0);
	expect(box!.x + box!.width).toBeLessThanOrEqual(360);
	expect(await fits()).toBe(true);
	await page.screenshot({
		path: `${OUT}/Typauswahl-360-light.png`,
		animations: 'disabled',
	});
	await page.getByTestId('type-login').click();
	await expect(page.getByTestId('item-editor')).toBeVisible();
	expect(await fits()).toBe(true);
	await page.screenshot({
		path: `${OUT}/Eintrag-neu-360-light.png`,
		animations: 'disabled',
		fullPage: true,
	});
	await page.emulateMedia({ colorScheme: 'dark' });
	await page.screenshot({
		path: `${OUT}/Eintrag-neu-360-dark.png`,
		animations: 'disabled',
		fullPage: true,
	});
	await page.emulateMedia({ colorScheme: 'light' });
	await page.getByTestId('cancel').click();
	await page.setViewportSize({ width: 1440, height: 900 });
});

test('quick search with and without results', async () => {
	await page.keyboard.press('ControlOrMeta+k');
	const search = page.getByRole('dialog').getByPlaceholder('Suchen');
	await search.fill('Ma');
	await shot('Suche');
	await search.fill('zzzz');
	await shot('Suche-leer');
	await page.keyboard.press('Escape');
});

test('empty states, dialogs, the menu of an entry and the trash', async () => {
	await navLink('Mit mir geteilt').click();
	await shot('Geteilt');
	await page.getByTestId('folder-new').click();
	await expect(page.getByRole('dialog')).toBeVisible();
	await shot('Ordner');
	await page.getByTestId('folder-name').fill('Leer');
	await page.getByTestId('folder-submit').click();
	await page.getByRole('treeitem', { name: 'Leer' }).click();
	await shot('Ordner-leer');
	await navLink('Alle Einträge').click();

	await page
		.getByTestId('item-title')
		.getByText('Mail', { exact: true })
		.click();
	await page.getByTestId('item-more').click();
	await shot('Eintrag-Menue');
	await page.keyboard.press('Escape');

	// Memo goes to the trash; the confirmation of "empty trash" is the board.
	await page
		.getByTestId('item-title')
		.getByText('Memo', { exact: true })
		.click();
	await page.getByTestId('item-more').click();
	await page.getByRole('menuitem', { name: 'In den Papierkorb' }).click();
	await navLink('Papierkorb').click();
	await page.getByTestId('item-title').getByText('Memo').click();
	await shot('Papierkorb');
	await page.getByTestId('empty-trash').click();
	await expect(page.getByRole('alertdialog')).toBeVisible();
	await shot('Endgueltig-loeschen');
	await page.getByRole('button', { name: 'Abbrechen' }).click();
	await page.getByTestId('restore').click();
	await navLink('Alle Einträge').click();
});

test('the pages of the sidebar', async () => {
	for (const [link, board] of [
		['Sicherheitsbericht', 'Sicherheit'],
		['Send', 'Send-leer'],
		['Notfallzugriff', 'Notfallzugriff-leer'],
		['Einstellungen', 'Einstellungen'],
		['Verwaltung', 'Verwaltung'],
	]) {
		await navLink(link).click();
		await expect(page).not.toHaveURL(/\/$/);
		await page.waitForLoadState('networkidle');
		// The report fills in while it checks.
		if (board === 'Sicherheit')
			await expect(page.getByTestId('health-summary')).toBeVisible();
		await shot(board);
		if (board === 'Einstellungen') {
			// The tabs that have a board of their own.
			for (const [tab, tabBoard] of [
				['Master-Passwort', 'Einst-Master'],
				['Sperren', 'Einst-Sperren'],
				['Darstellung', 'Einst-Darstellung'],
			]) {
				await navLink(tab).click();
				await page.waitForLoadState('networkidle');
				await shot(tabBoard);
			}
			await navLink('Alle Einträge').click();
			await vaultLoaded(page);
		} else await back();
	}
});

// The organisation screens: list, create dialog, members with an open
// invitation, teams, policies with service account and provisioner, audit,
// the join page of the invitation, and the 360 px checks.
test('organisations: list, members, teams, policies, audit, invitation', async () => {
	await navLink('Organisationen').click();
	await page.getByTestId('org-new').click();
	await expect(page.getByRole('dialog')).toBeVisible();
	await shot('Org-anlegen');
	await page.getByTestId('org-name').fill('Nordlicht GmbH');
	await page.getByTestId('org-create').click();
	await expect(page).toHaveURL(/\/orgs\/[^/]+$/);
	await expect(page.getByTestId(`member-${ADMIN}`)).toBeVisible();
	await page.waitForLoadState('networkidle');
	await shot('Organisation');

	await page.getByTestId('invite-open').click();
	await expect(page.getByRole('dialog')).toBeVisible();
	await shot('Mitglied-einladen');
	await page.getByTestId('invite-email').fill('kim@nordlicht.example');
	await page.getByTestId('invite-submit').click();
	const invitation = page.getByTestId('invitation-kim@nordlicht.example');
	await expect(invitation).toBeVisible();
	const inviteLink = (
		await page
			.getByText(/\/invite\/org\//)
			.first()
			.innerText()
	).trim();

	await page.getByRole('tab', { name: 'Teams' }).click();
	await page.getByTestId('team-create-name').fill('Betrieb');
	await page.getByTestId('team-create').click();
	await expect(page.getByTestId('team-name')).toHaveText('Betrieb');
	await shot('Team-bearbeiten');
	await page.getByRole('button', { name: 'Fertig', exact: true }).click();
	await shot('Org-Teams');

	await page.getByRole('tab', { name: 'Richtlinien' }).click();
	await expect(page.getByTestId('policy-toggle')).toBeVisible();
	await expect(page.getByTestId('sa-create')).toBeEnabled();
	await page.getByTestId('sa-create').click();
	await page.getByTestId('sa-name').fill('ci-runner');
	await page.getByTestId('sa-submit').click();
	await expect(page.getByTestId('sa-token')).toBeVisible();
	await shot('Service-Token');
	// Only a successful copy lets the dialog close without asking.
	await context.grantPermissions(['clipboard-write']);
	await page.getByRole('button', { name: 'Token kopieren' }).click();
	await page.getByTestId('sa-done').click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.getByTestId('provisioner-create').click();
	await expect(page.getByTestId('provisioner-command')).toBeVisible();
	await shot('Provisioner');
	// Only a copied command lets the dialog close without asking.
	await page.getByRole('button', { name: 'Befehl kopieren' }).click();
	await page.getByRole('button', { name: 'Fertig', exact: true }).click();
	await page
		.getByRole('tab', { name: 'Richtlinien' })
		.scrollIntoViewIfNeeded();
	await shot('Org-Richtlinien');

	await page.getByRole('tab', { name: 'Mitglieder' }).click();
	await page
		.locator('[data-testid^="member-provisioner-"]')
		.getByTestId('member-remove')
		.click();
	await expect(page.getByRole('alertdialog')).toBeVisible();
	await shot('Mitglied-entfernen');
	await page.getByRole('button', { name: 'Abbrechen' }).click();

	await page.getByRole('tab', { name: 'Audit-Log' }).click();
	await expect(page.getByTestId('audit-row').first()).toBeVisible();
	await shot('Org-Audit');

	// What the invited person sees.
	const guest = await (
		await context.browser()!.newContext({ locale: 'de-DE' })
	).newPage();
	await guest.goto(inviteLink);
	await expect(guest.getByTestId('invite-summary')).toBeVisible();
	await shot('Org-Einladung', ['light', 'dark'], guest);
	await guest.context().close();

	// 360 px: the page and the invite dialog fit.
	await page.getByRole('tab', { name: 'Mitglieder' }).click();
	await page.setViewportSize({ width: 360, height: 780 });
	expect(await fits()).toBe(true);
	await page.screenshot({
		path: `${OUT}/Organisation-360-light.png`,
		animations: 'disabled',
	});
	await page.getByTestId('invite-open').click();
	await expect(page.getByRole('dialog')).toBeVisible();
	expect(await fits()).toBe(true);
	await page.screenshot({
		path: `${OUT}/Mitglied-einladen-360-light.png`,
		animations: 'disabled',
	});
	await page.keyboard.press('Escape');
	await page.emulateMedia({ colorScheme: 'dark' });
	await page.screenshot({
		path: `${OUT}/Organisation-360-dark.png`,
		animations: 'disabled',
	});
	await page.emulateMedia({ colorScheme: 'light' });
	await page.setViewportSize({ width: 1440, height: 900 });

	await navLink('Organisationen').click();
	await expect(page.getByTestId(/^org-/).first()).toBeVisible();
	await shot('Organisationen');
	await navLink('Alle Einträge').click();
	await vaultLoaded(page);
});

// Sharing, Send and requests: an org vault with an item to share, Sends and
// a request on the Send page, and the public pages of their links (a
// browser without a session, like the recipient's).
test('sharing, Send, requests and their public pages', async () => {
	await page.locator('[data-testid^="vault-new-"]').click();
	await expect(page.getByTestId('vault-name')).toBeVisible();
	await shot('Tresor-anlegen');
	await page.getByTestId('vault-name').fill('Buchhaltung');
	await page.getByTestId('vault-submit').click();
	await page
		.getByTestId(/^group-(?!private)/)
		.getByRole('button', { name: /Buchhaltung/ })
		.click();
	await page.getByTestId('new-item').click();
	await page.getByTestId('type-login').click();
	await page.getByTestId('title').fill('GitHub');
	await page.getByTestId('save').click();
	await expect(page.getByTestId('item-detail')).toBeVisible();
	await page.getByTestId('item-share').click();
	await expect(page.getByTestId('item-share-role')).toBeVisible();
	await shot('Eintrag-teilen');
	await page.keyboard.press('Escape');
	await page.getByTestId('vault-share').click();
	await expect(page.getByTestId('share-role')).toBeVisible();
	await shot('Tresor-teilen');
	await page.keyboard.press('Escape');

	// A Send with a password, whose link the board shows once.
	await navLink('Send').click();
	await page.getByTestId('send-new').click();
	await page.getByTestId('send-title').fill('VPN-Zugang für Hafenkontor');
	await page
		.getByTestId('send-text')
		.fill('Benutzer: hafenkontor-gast\nPasswort: Moos-Anker-Fjord-28');
	await page.getByTestId('send-max-views').fill('3');
	await page.getByTestId('send-password').fill('Schick-es-anders-91');
	await shot('Neuer-Send', ['light']);
	await page.getByTestId('send-create').click();
	await expect(page.getByTestId('send-link')).toBeVisible();
	await shot('Send-Link');
	const locked = (await page.getByTestId('send-link').textContent()) ?? '';
	await page.getByTestId('send-link-done').click();
	// One without, which the recipient opens.
	await page.getByTestId('send-new').click();
	await page.getByTestId('send-title').fill('WLAN für Gäste');
	await page.getByTestId('send-text').fill('nordlicht-gast / Lotse-Fjord-77');
	await page.getByTestId('send-create').click();
	const open = (await page.getByTestId('send-link').textContent()) ?? '';
	await page.getByTestId('send-link-done').click();
	// A request into the first vault (Privat).
	await page.getByTestId('request-new').click();
	await page.getByTestId('request-label').fill('Zertifikat von Hafenkontor');
	await page.getByTestId('request-max').fill('3');
	await shot('Anfrage-neu');
	await page.getByTestId('request-create').click();
	const request = (await page.getByTestId('send-link').textContent()) ?? '';
	await page.getByTestId('send-link-done').click();
	await expect(page.getByTestId('send-row')).toHaveCount(2);
	await shot('Send');

	// The public pages, in German like the others.
	const guest = await page
		.context()
		.browser()!
		.newContext({ locale: 'de-DE' });
	const pub = await guest.newPage();
	await pub.goto(locked);
	await expect(pub.getByTestId('send-open')).toBeVisible();
	await shot('Send-Passwort', ['light', 'dark'], pub);
	await pub.goto(open);
	await pub.getByTestId('send-open').click();
	await expect(pub.getByTestId('send-text')).toBeVisible();
	await shot('Send-oeffentlich', ['light', 'dark'], pub);
	// No bar wider than the window, nor in the dark.
	await pub.setViewportSize({ width: 360, height: 780 });
	expect(await fits(pub)).toBe(true);
	for (const mode of ['light', 'dark'] as const) {
		await pub.emulateMedia({ colorScheme: mode });
		await pub.screenshot({
			path: `${OUT}/Send-oeffentlich-360-${mode}.png`,
			animations: 'disabled',
		});
	}
	await pub.goto(request);
	await pub.getByTestId('request-mode').getByText('Datei').click();
	await pub.getByTestId('request-file').setInputFiles({
		name: 'hafenkontor-zertifikat.p12',
		mimeType: 'application/octet-stream',
		buffer: Buffer.alloc(4096, 7),
	});
	await expect(pub.getByText('hafenkontor-zertifikat.p12')).toBeVisible();
	expect(await fits(pub)).toBe(true);
	await shot('Anfrage-oeffentlich', ['light', 'dark'], pub);
	// An unknown link: the neutral page.
	await pub.goto(
		`/s/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}#${'A'.repeat(43)}`
	);
	await expect(pub.getByTestId('send-error')).toBeVisible();
	await shot('Send-abgelaufen', ['light', 'dark'], pub);
	await guest.close();

	// The share dialog stays inside a 360 px window.
	await navLink('Alle Einträge').click();
	await page
		.getByTestId(/^group-(?!private)/)
		.getByRole('button', { name: /Buchhaltung/ })
		.click();
	await page.setViewportSize({ width: 360, height: 780 });
	await page.getByTestId('vault-share').click();
	await expect(page.getByTestId('share-role')).toBeVisible();
	const box = await page.getByRole('dialog').boundingBox();
	expect(box!.x).toBeGreaterThanOrEqual(0);
	expect(box!.x + box!.width).toBeLessThanOrEqual(360);
	expect(await fits()).toBe(true);
	await page.screenshot({
		path: `${OUT}/Tresor-teilen-360-light.png`,
		animations: 'disabled',
	});
	await page.emulateMedia({ colorScheme: 'dark' });
	await page.screenshot({
		path: `${OUT}/Tresor-teilen-360-dark.png`,
		animations: 'disabled',
	});
	await page.emulateMedia({ colorScheme: 'light' });
	await page.keyboard.press('Escape');
	await page.setViewportSize({ width: 1440, height: 900 });
});

test('the frame at 360 px: the sidebar folds into a drawer', async () => {
	await page.setViewportSize({ width: 360, height: 780 });
	// The vault toolbar wraps: nothing is wider than the window.
	await expect(page.getByTestId('new-item')).toBeVisible();
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth
		)
	).toBe(true);
	await page.screenshot({
		path: `${OUT}/Tresor-360-light.png`,
		animations: 'disabled',
	});
	for (const mode of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: mode });
		await page.screenshot({
			path: `${OUT}/Rahmen-360-${mode}.png`,
			animations: 'disabled',
		});
		await page.getByRole('button', { name: 'Navigation öffnen' }).click();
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

// Settings and the security report at 360 px: the section navigation wraps
// above the content, nothing is wider than the window.
test('settings and the security report at 360 px', async () => {
	await page.setViewportSize({ width: 360, height: 780 });
	const via = async (link: string) => {
		await page.getByRole('button', { name: 'Navigation öffnen' }).click();
		await page
			.getByRole('dialog')
			.getByRole('link', { name: link, exact: true })
			.click();
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await page.waitForLoadState('networkidle');
		expect(await fits()).toBe(true);
	};
	const shots = async (name: string) => {
		for (const mode of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: mode });
			await page.screenshot({
				path: `${OUT}/${name}-360-${mode}.png`,
				animations: 'disabled',
			});
		}
		await page.emulateMedia({ colorScheme: 'light' });
	};
	await via('Einstellungen');
	await expect(page.getByTestId('two-factor')).toBeVisible();
	await shots('Einstellungen');
	await page.getByRole('link', { name: 'Master-Passwort' }).click();
	await expect(page.getByTestId('master-form')).toBeVisible();
	expect(await fits()).toBe(true);
	await via('Sicherheitsbericht');
	await expect(page.getByTestId('health-summary')).toBeVisible();
	await shots('Sicherheit');
	await page.setViewportSize({ width: 1440, height: 900 });
	await navLink('Alle Einträge').click();
	await vaultLoaded(page);
});

test('lock, a wrong master password, sign out', async () => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.getByTestId('lock').click();
	await expect(page).toHaveURL(/\/unlock$/);
	await shot('Entsperren');
	await unlock('Wrong-Pw#0000000000');
	await expect(page.getByText('Master-Passwort falsch.')).toBeVisible();
	await shot('Falsches-Passwort');
	await unlock(MASTER_PASSWORD);
	await vaultLoaded(page);
	await page.getByTestId('account-menu').click();
	await page.getByRole('menuitem', { name: 'Abmelden' }).click();
	await expect(page).toHaveURL(/\/login$/);
	await shot('Anmelden');
});

// The signed-out screens that need no account (the instance answers like a
// WireCloud one for two of them).
test('signed-out screens: WireCloud, invitation, reset, no server', async () => {
	await page.route('**/api/v1/instance', async (route) => {
		const real = await route.fetch();
		await route.fulfill({
			response: real,
			json: {
				...((await real.json()) as Record<string, unknown>),
				authMode: 'wirecloud',
				wirecloudUrl: 'http://127.0.0.1:1',
			},
		});
	});
	await page.goto('/login');
	await expect(
		page.getByRole('button', { name: 'Mit WireCloud anmelden' })
	).toBeVisible();
	await shot('Anmelden-WireCloud');
	await page.goto('/login?wc_error=no_grant');
	await expect(page.getByText('Kein Zugang zu WireVault')).toBeVisible();
	await shot('WireCloud-Fehler');
	await page.unroute('**/api/v1/instance');

	await page.goto('/register?invite=einladung-nordlicht-0123456789');
	await expect(
		page.getByText('Die Einladung gilt nur für diese Adresse.')
	).toBeVisible();
	await shot('Registrieren');
	await page.goto('/register');
	await expect(
		page.getByText('Diese Einladung gilt nicht mehr')
	).toBeVisible();
	await shot('Einladung-ungueltig');
	await page.goto('/reset-password/abc');
	await expect(
		page.getByText('Dein Master-Passwort bleibt gleich')
	).toBeVisible();
	await shot('Passwort-zuruecksetzen');
	await page.goto('/offline');
	await expect(page.getByText('ist gerade nicht erreichbar.')).toBeVisible();
	await shot('Kein-Server');
});

test('signed in: connect pages, recovery, two-factor setup', async () => {
	await page.goto('/login');
	await page.getByLabel('E-Mail').fill(ADMIN);
	await page
		.getByLabel('Login-Passwort', { exact: true })
		.fill(LOGIN_PASSWORD);
	await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
	await expect(page).toHaveURL(/\/unlock$/);
	await unlock(MASTER_PASSWORD);
	await vaultLoaded(page);

	// A one-time code without asking the server for one.
	await page.route('**/api/v1/desktop/codes', (route) =>
		route.fulfill({ json: { code: 'wvc_7tQm2LxR9bKe4HsZ' } })
	);
	const state = 'st4te_abcdefghijklmnopqrstuvwx';
	const challenge = 'c'.repeat(43);
	await page.goto(
		`/connect-cli?mode=paste&state=${state}&challenge=${challenge}`
	);
	await page.getByTestId('connect-cli').click();
	await expect(page.getByTestId('connect-code')).toBeVisible();
	await shot('CLI-verbinden');
	await page.goto('/connect-extension');
	await ready();
	await shot('Extension-verbinden');
	await page.goto(
		`/connect-desktop?port=41234&state=${state}&challenge=${challenge}`
	);
	await ready();
	await shot('Desktop-bestaetigen');
	await page.unroute('**/api/v1/desktop/codes');

	await page.goto('/recover');
	await ready();
	await shot('Wiederherstellen');
	await page.goto('/recovery-wait');
	await ready();
	await shot('Wiederherstellen-warten');
});

test('two-factor: setup, second step and backup code', async () => {
	await page.goto('/two-factor-setup');
	await ready();
	await shot('Zwei-Faktor-einrichten');
	await page.goto('/');
	await unlock(MASTER_PASSWORD);
	await vaultLoaded(page);
	await navLink('Einstellungen').click();
	const section = page.getByTestId('two-factor');
	await section
		.getByRole('button', { name: 'Einschalten', exact: true })
		.click();
	await section.getByLabel('Login-Passwort').fill(LOGIN_PASSWORD);
	await section.getByRole('button', { name: 'Bestätigen' }).click();
	await expect(section.locator('svg[role=img]')).toBeVisible();
	const key = (await section.locator('code').innerText()).replace(/\s/g, '');
	await section.getByLabel('Code aus deiner App').fill(await freshTotp(key));
	await section
		.getByRole('button', { name: 'Zwei-Faktor-Anmeldung einschalten' })
		.click();
	await section
		.getByText('Ich habe die Backup-Codes sicher aufbewahrt')
		.click();
	await section.getByRole('button', { name: 'Fertig' }).click();
	await page.getByTestId('account-menu').click();
	await page.getByRole('menuitem', { name: 'Abmelden' }).click();
	await expect(page).toHaveURL(/\/login$/);
	await page.getByLabel('E-Mail').fill(ADMIN);
	await page
		.getByLabel('Login-Passwort', { exact: true })
		.fill(LOGIN_PASSWORD);
	await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
	await expect(page.getByTestId('totp-form')).toBeVisible();
	await shot('Zwei-Faktor-Code');
	await page.getByRole('button', { name: 'Backup-Code verwenden' }).click();
	await expect(page.getByText('Nicht der Recovery-Code')).toBeVisible();
	await shot('Backup-Code');
});
