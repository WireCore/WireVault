import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	ADMIN,
	MASTER_PASSWORD,
	authTimes,
	begin,
	readCodesAndContinue,
	setMasterPassword,
	shot,
	signIn,
	submitCredentials,
	test,
	unlock,
	watchCsp,
} from './helpers';

// One account in three browser contexts: one signs another out, then all
// other sessions at once.
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let contexts: BrowserContext[] = [];
let a: Page;
let b: Page;
let c: Page;
const csp: string[] = [];

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	authTimes.push(Date.now(), Date.now());
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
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
});

const sessions = (page: Page) =>
	page.getByTestId('sessions').getByTestId('session');

async function signInAndUnlock(page: Page) {
	await signIn(page, ADMIN);
	await unlock(page, MASTER_PASSWORD);
	await expect(page.getByTestId('new-item')).toBeVisible();
}
async function toSessions(page: Page) {
	await begin(page);
	await page.getByRole('link', { name: 'Settings' }).click();
	await expect(page.getByTestId('sessions')).toBeVisible();
}

test('A signs B out: after a reload B is on the sign-in page', async () => {
	await a.goto('/');
	await expect(a).toHaveURL(/\/setup$/);
	await submitCredentials(a, ADMIN, 'Create account');
	await setMasterPassword(a, MASTER_PASSWORD);
	await readCodesAndContinue(a);
	await signInAndUnlock(b);

	await toSessions(a);
	await expect(sessions(a)).toHaveCount(2);
	await expect(sessions(a).filter({ hasText: 'this session' })).toHaveCount(
		1
	);
	await shot(a, 'sessions');
	await sessions(a)
		.filter({ hasNotText: 'this session' })
		.getByRole('button', { name: 'Sign out' })
		.click();
	await expect(sessions(a)).toHaveCount(1);

	await b.reload();
	await expect(b).toHaveURL(/\/login/);
	// A's own session goes on.
	await a.reload();
	await expect(a).toHaveURL(/\/unlock$/);
});

test('"Sign out all other sessions" ends every session but the own one', async () => {
	await signInAndUnlock(b);
	await signInAndUnlock(c);
	await toSessions(a);
	await expect(sessions(a)).toHaveCount(3);
	await a
		.getByRole('button', { name: 'Sign out all other sessions' })
		.click();
	await expect(sessions(a)).toHaveCount(1);

	for (const page of [b, c]) {
		await page.reload();
		await expect(page).toHaveURL(/\/login/);
	}
	await a.reload();
	await expect(a).toHaveURL(/\/unlock$/);
});
