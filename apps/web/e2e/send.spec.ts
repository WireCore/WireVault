import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
	expect,
	type Browser,
	type BrowserContext,
	type Page,
} from '@playwright/test';
import { assertE2eDatabase, connect, dumpAllRows } from './database';
import {
	ADMIN,
	MASTER_PASSWORD,
	quietStart,
	readCodesAndContinue,
	row,
	setMasterPassword,
	submitCredentials,
	test,
	unlock,
	watchCsp,
} from './helpers';

// Send and Reverse Send end to end: the owner makes links in the vault app;
// recipients and submitters open them in fresh browser contexts without a
// cookie. The public page reads the key from the fragment, drops it from
// the address bar, and never calls a signed-in route.

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

const MiB = 1024 * 1024;
// Two blocks, and bytes that cannot hide in a dump by chance.
const FILE = Buffer.from(
	Array.from({ length: MiB + 777 }, (_, i) => (i * 7919 + 29) % 256)
);
const TEXT = 'Marker-Send-Text äöü ✓';
const GONE =
	'It may have expired, been used up or deleted, or the password is wrong.';

let owner: BrowserContext;
let a: Page;
const csp: string[] = [];

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	owner = await browser.newContext();
	a = await owner.newPage();
	await watchCsp(a, csp);
	await a.goto('/');
	await expect(a).toHaveURL(/\/setup$/);
	await submitCredentials(a, ADMIN, 'Create account');
	await setMasterPassword(a, MASTER_PASSWORD);
	await readCodesAndContinue(a);
	await toSends();
});

async function toSends() {
	await a.getByRole('link', { name: 'Send', exact: true }).click();
	await expect(a).toHaveURL(/\/sends$/);
}
// A reload locks the vault; the Send page then loads its lists afresh.
async function reloadSends() {
	await a.reload();
	await unlock(a, MASTER_PASSWORD);
	await toSends();
}
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	await owner.close();
});

type NewSend = {
	text?: string;
	file?: { name: string; buffer: Buffer };
	maxViews?: string;
	password?: string;
};

// Makes a Send in the owner's tab and reads its link, shown once.
async function createSend(send: NewSend) {
	await a.getByTestId('send-new').click();
	await a.getByTestId('send-title').fill('Marker-Title');
	if (send.file) {
		await a
			.getByTestId('send-mode')
			.getByText('File', { exact: true })
			.click();
		await a.getByTestId('send-file').setInputFiles({
			...send.file,
			mimeType: 'application/octet-stream',
		});
	} else await a.getByTestId('send-text').fill(send.text ?? '');
	if (send.maxViews)
		await a.getByTestId('send-max-views').fill(send.maxViews);
	if (send.password)
		await a.getByLabel('Password (optional)').fill(send.password);
	await a.getByTestId('send-create').click();
	const link = (await a.getByTestId('send-link').textContent()) ?? '';
	expect(link).toMatch(
		/^http:\/\/localhost:8080\/s\/[0-9a-f-]{36}#[\w-]{43}$/
	);
	await a.getByTestId('send-link-done').click();
	await expect(a.getByTestId('send-link')).toHaveCount(0);
	// Not again: the list has no link.
	await expect(a.getByText(link)).toHaveCount(0);
	return link;
}

// A fresh browser without cookies; every request it makes is recorded.
async function stranger(browser: Browser) {
	const context = await browser.newContext();
	const page = await context.newPage();
	await watchCsp(page, csp);
	const requests: string[] = [];
	page.on('request', (r) => requests.push(r.url()));
	return { context, page, requests };
}

// Only the public API, never a signed-in route or `/api/auth`, and the
// fragment's key never in a request.
function onlyPublic(requests: string[], link: string) {
	const key = link.split('#')[1];
	const api = requests.filter((u) => new URL(u).pathname.startsWith('/api/'));
	expect(api.length).toBeGreaterThan(0);
	for (const u of api)
		expect(new URL(u).pathname).toMatch(/^\/api\/v1\/public\//);
	for (const u of requests) expect(u).not.toContain(key);
}

test('a text Send opens in a fresh browser; the key leaves the address bar', async ({
	browser,
}) => {
	const link = await createSend({ text: TEXT });
	const s = await stranger(browser);
	await s.page.goto(link);
	await expect(s.page.getByTestId('send-warning')).toBeVisible();
	expect(s.page.url()).toBe(link.split('#')[0]);
	await s.page.getByTestId('send-open').click();
	await expect(s.page.getByTestId('send-text')).toHaveText(TEXT);
	await expect(s.page.getByTestId('send-title')).toHaveText('Marker-Title');
	await expect(s.page.getByTestId('send-sender')).toContainText(ADMIN);
	onlyPublic(s.requests, link);
	expect(await s.context.cookies()).toEqual([]);
	await s.context.close();

	// The owner's list counts the view; the server never saw the plaintext.
	await reloadSends();
	await expect(a.getByTestId('send-views').first()).toHaveText('1 view');
	// The title, sealed for the owner, comes back after the reload.
	await expect(a.getByTestId('send-row-title').first()).toHaveText(
		'Marker-Title'
	);
	const dump = await dumpAllRows();
	expect(dump).not.toContain('Marker-Send-Text');
	expect(dump).not.toContain('Marker-Title');
});

test('a file Send downloads byte for byte', async ({ browser }) => {
	const link = await createSend({
		file: { name: 'Marker-File.bin', buffer: FILE },
	});
	const s = await stranger(browser);
	await s.page.goto(link);
	await s.page.getByTestId('send-open').click();
	const download = s.page.waitForEvent('download');
	await s.page.getByTestId('send-download').click();
	const file = await download;
	expect(file.suggestedFilename()).toBe('Marker-File.bin');
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- Playwright's download file
	expect(readFileSync(await file.path()).equals(FILE)).toBe(true);
	await expect(s.page.getByTestId('send-text')).toHaveCount(0);
	onlyPublic(s.requests, link);
	await s.context.close();
	expect(await dumpAllRows()).not.toContain('Marker-File.bin');
});

test('a password Send: a wrong password is the neutral text and no view; one view at most', async ({
	browser,
}) => {
	const link = await createSend({
		text: TEXT,
		password: 'Send-Pw-42',
		maxViews: '1',
	});
	const s = await stranger(browser);
	await s.page.goto(link);
	const password = s.page.getByLabel('Password', { exact: true });
	await password.fill('wrong');
	await s.page.getByTestId('send-open').click();
	await expect(s.page.getByTestId('send-error')).toHaveText(GONE);
	// The wrong try used no view: the only one opens it now.
	await password.fill('Send-Pw-42');
	await s.page.getByTestId('send-open').click();
	await expect(s.page.getByTestId('send-text')).toHaveText(TEXT);
	onlyPublic(s.requests, link);
	await s.context.close();

	const again = await stranger(browser);
	await again.page.goto(link);
	await expect(again.page.getByTestId('send-error')).toHaveText(GONE);
	await expect(again.page.getByTestId('send-open')).toHaveCount(0);
	await again.context.close();
});

test('a request takes a text and a file from a stranger; the owner takes them in as notes', async ({
	browser,
}) => {
	await a.getByTestId('request-new').click();
	await a.getByTestId('request-max').fill('2');
	await a.getByTestId('request-label').fill('Marker-Label');
	await a.getByTestId('request-create').click();
	const link = (await a.getByTestId('send-link').textContent()) ?? '';
	expect(link).toMatch(
		/^http:\/\/localhost:8080\/r\/[0-9a-f-]{36}#[\w-]{43}$/
	);
	await a.getByTestId('send-link-done').click();

	const s = await stranger(browser);
	await s.page.goto(link);
	expect(s.page.url()).toBe(link.split('#')[0]);
	await s.page.getByTestId('request-text').fill('Marker-Submitted-Text');
	await s.page.getByTestId('request-submit').click();
	await expect(s.page.getByTestId('request-sent')).toBeVisible();
	// Only the fragment differs: without a new load the page would stay.
	await s.page.goto('about:blank');
	await s.page.goto(link);
	await s.page
		.getByTestId('request-mode')
		.getByText('File', { exact: true })
		.click();
	await s.page.getByTestId('request-file').setInputFiles({
		name: 'Marker-Upload.bin',
		mimeType: 'application/octet-stream',
		buffer: FILE,
	});
	await s.page.getByTestId('request-submit').click();
	await expect(s.page.getByTestId('request-sent')).toBeVisible();
	onlyPublic(s.requests, link);
	expect(await s.context.cookies()).toEqual([]);
	// Full now: the neutral text.
	// Only the fragment differs: without a new load the page would stay.
	await s.page.goto('about:blank');
	await s.page.goto(link);
	await expect(s.page.getByTestId('request-error')).toHaveText(GONE);
	await s.context.close();
	const dump = await dumpAllRows();
	expect(dump).not.toContain('Marker-Upload.bin');
	expect(dump).not.toContain('Marker-Label');

	await reloadSends();
	await expect(a.getByTestId('request-row-label')).toHaveText('Marker-Label');
	await expect(a.getByTestId('request-pending')).toHaveText('Take in 2');
	// Read before anything is taken in: the text shown, the file downloaded.
	await a.getByTestId('request-view').click();
	await expect(a.getByTestId('submission-text')).toHaveText(
		'Marker-Submitted-Text'
	);
	await expect(a.getByTestId('submission-file')).toHaveText(
		'Marker-Upload.bin'
	);
	const early = a.waitForEvent('download');
	await a.getByTestId('submission-download').click();
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- Playwright's download file
	expect(readFileSync(await (await early).path()).equals(FILE)).toBe(true);
	// The text alone, from the dialog; the file with the button of the row.
	await a.getByTestId('submission-take').first().click();
	await expect(a.getByTestId('submission')).toHaveCount(1);
	await a.keyboard.press('Escape');
	await expect(a.getByTestId('request-pending')).toHaveText('Take in 1');
	const allItems = a.getByRole('link', { name: 'All items', exact: true });
	const notes = row(a, 'Marker-Label');
	await allItems.click();
	await expect(notes).toHaveCount(1);
	const textTitle = /Marker-Label, [^]*?\d:\d\d:\d\d/.exec(
		(await notes.textContent()) ?? ''
	)![0];
	await notes.click();
	await expect(a.getByTestId('item-detail')).toContainText(
		'Marker-Submitted-Text'
	);
	await toSends();
	await a.getByTestId('request-intake').click();
	await expect(a.getByTestId('sends-notice')).toHaveText('Taken in: 1');
	// Used up and empty: the request is gone.
	await expect(a.getByTestId('request-row')).toHaveCount(0);
	// Acknowledged: the server holds no submission any more.
	const db = await connect();
	try {
		const [{ n }] = await db.query<{ n: bigint }[]>(
			'SELECT COUNT(*) AS n FROM SendSubmission'
		);
		expect(Number(n)).toBe(0);
	} finally {
		await db.end();
	}

	// Both carry the name of the request and their own time.
	await allItems.click();
	await expect(notes).toHaveCount(2);
	await notes.filter({ hasNotText: textTitle }).click();
	await expect(a.getByTestId('attachment-name')).toHaveText([
		'Marker-Upload.bin',
	]);
	const download = a.waitForEvent('download');
	await a.getByTestId('attachment-download').click();
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- Playwright's download file
	expect(readFileSync(await (await download).path()).equals(FILE)).toBe(true);
});
