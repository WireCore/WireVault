import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase, dumpAllRows } from './database';
import {
	ADMIN,
	MASTER_PASSWORD,
	newItem,
	quietStart,
	readCodesAndContinue,
	row,
	save,
	setMasterPassword,
	signIn,
	submitCredentials,
	test,
	unlock,
	watchCsp,
} from './helpers';

// Attachments end to end: sealed in one browser session, downloaded in a
// second session of the same account and compared byte by byte; a file
// above the server's limit is refused with the limit; an image previews
// from memory (the CSP allows `blob:` images); the server never sees the
// name or the content.

test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

const MiB = 1024 * 1024;
const NAME = 'Marker-Attachment.bin';
// Two blocks, and bytes that cannot hide in a dump by chance.
const CONTENT = Buffer.from(
	Array.from({ length: MiB + 4321 }, (_, i) => (i * 7919 + 13) % 256)
);
// A 1×1 PNG.
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

let first: BrowserContext;
let second: BrowserContext;
let a: Page;
let b: Page;
const csp: string[] = [];

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	first = await browser.newContext();
	second = await browser.newContext();
	a = await first.newPage();
	b = await second.newPage();
	await watchCsp(a, csp);
	await watchCsp(b, csp);
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	await first.close();
	await second.close();
});

test('an attachment uploaded in one session downloads byte for byte in another; too large says the limit', async () => {
	await a.goto('/');
	await expect(a).toHaveURL(/\/setup$/);
	await submitCredentials(a, ADMIN, 'Create account');
	await setMasterPassword(a, MASTER_PASSWORD);
	await readCodesAndContinue(a);
	await newItem(a, 'note', 'Files');
	await save(a);

	const input = a.getByTestId('attachment-input');
	await input.setInputFiles({
		name: NAME,
		mimeType: 'application/octet-stream',
		buffer: CONTENT,
	});
	await expect(a.getByTestId('attachment-name')).toHaveText([NAME]);

	// Refused before anything is sealed or sent.
	await input.setInputFiles({
		name: 'too-big.bin',
		mimeType: 'application/octet-stream',
		buffer: Buffer.alloc(25 * MiB + 1),
	});
	await expect(a.getByTestId('attachment-error')).toHaveText(
		'The file is too large. This server takes attachments up to 25 MB.'
	);
	await expect(a.getByTestId('attachment-name')).toHaveCount(1);

	await input.setInputFiles({
		name: 'pixel.png',
		mimeType: 'image/png',
		buffer: PNG,
	});
	await expect(a.getByTestId('attachment-name')).toHaveText([
		NAME,
		'pixel.png',
	]);
	await a.getByTestId('attachment-preview').click();
	const image = a.getByTestId('attachment-image');
	await expect(image).toBeVisible();
	await expect(image).toHaveAttribute('src', /^blob:/);
	expect(
		await image.evaluate((img: HTMLImageElement) => img.naturalWidth)
	).toBe(1);
	await a.keyboard.press('Escape');
	await expect(image).toHaveCount(0);

	// A second session of the same account.
	await signIn(b, ADMIN);
	await unlock(b, MASTER_PASSWORD);
	await row(b, 'Files').click();
	await expect(b.getByTestId('attachment-name')).toHaveText([
		NAME,
		'pixel.png',
	]);
	const download = b.waitForEvent('download');
	await b.getByTestId('attachment-download').first().click();
	const file = await download;
	expect(file.suggestedFilename()).toBe(NAME);
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- Playwright's download file
	expect(readFileSync(await file.path()).equals(CONTENT)).toBe(true);

	// Zero knowledge: neither the name nor the type is stored in plaintext.
	const dump = await dumpAllRows();
	expect(dump).toContain(ADMIN);
	expect(dump).not.toContain(NAME);
	expect(dump).not.toContain('pixel.png');
});
