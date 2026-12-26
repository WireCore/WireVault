import { execFileSync } from 'node:child_process';
import { expect } from '@playwright/test';
import { assertE2eDatabase, query } from './database';
import {
	ADMIN,
	MASTER_PASSWORD,
	newItem,
	newMails,
	quietStart,
	readCodesAndContinue,
	save,
	setMasterPassword,
	startMailServer,
	submitCredentials,
	test,
} from './helpers';

// The security mail for a sign-in from a new device and network, end to end
// through maildev. The account is made on the server without mail (so no
// address to verify), then signs in on the twin server with mail
// (`startMailServer`), which trusts `X-Forwarded-For` here: the browser comes
// as Edge on Windows from 203.0.113.5, both new for the account. The
// emergency access mails are checked in emergency.spec.ts.
const MAIL_SERVER = 'http://localhost:8090';
const ITEM = 'Security-Mail-Item-Marker';
const ITEM_USER = 'security-mail-user-marker';
const EDGE_ON_WINDOWS =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0';

test.describe.configure({ mode: 'serial' });

let stopMailServer: (() => void) | undefined;

test.beforeAll(async () => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	stopMailServer = await startMailServer({ TRUST_PROXY: 'true' });
});
test.afterAll(() => stopMailServer?.());

test('a sign-in from a new device and network mails the owner where from, without item data', async ({
	page,
	browser,
}) => {
	await page.goto('/');
	await expect(page).toHaveURL(/\/setup$/);
	await submitCredentials(page, ADMIN, 'Create account');
	await setMasterPassword(page, MASTER_PASSWORD);
	await readCodesAndContinue(page);
	await newItem(page, 'login', ITEM);
	await page.getByTestId('value-username').fill(ITEM_USER);
	await save(page);
	// The server with mail lets only verified addresses sign in.
	await query('UPDATE User SET emailVerified = 1 WHERE email = ?', [ADMIN]);

	const seen = (await newMails()).map((m) => m.id);
	const context = await browser.newContext({
		userAgent: EDGE_ON_WINDOWS,
		extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.5' },
	});
	try {
		const other = await context.newPage();
		await other.goto(`${MAIL_SERVER}/login`);
		await submitCredentials(other, ADMIN, 'Sign in');
		await expect(other).toHaveURL(/\/unlock$/);
	} finally {
		await context.close();
	}

	await expect
		.poll(
			async () =>
				(await newMails(seen)).map(
					(m) => `${m.to[0].address}: ${m.subject}`
				),
			{ timeout: 30_000 }
		)
		.toEqual([`${ADMIN}: New sign-in to your WireVault account`]);
	const [mail] = await newMails(seen);
	expect(mail.html).toContain('Device: Edge, Windows');
	expect(mail.html).toContain('Network: 203.0.113.0/24');
	expect(mail.html).not.toContain(ITEM);
	expect(mail.html).not.toContain(ITEM_USER);
});
