import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
	expect,
	type BrowserContext,
	type Locator,
	type Page,
} from '@playwright/test';
import {
	initSync,
	lockAll,
	publicKeyOf,
	releaseKey,
	unlockAccount,
	unwrapMembershipKey,
	unwrapMembershipRecovery,
	unwrapOrgKey,
} from '@wirevault/core-wasm';
import { assertE2eDatabase, query } from './database';
import {
	ADMIN,
	GUEST,
	LOGIN_PASSWORD,
	MASTER_PASSWORD,
	NEW_MASTER_PASSWORD,
	authTimes,
	link,
	newItem,
	pace,
	readCodesAndContinue,
	row,
	save,
	setMasterPassword,
	shot,
	submitCredentials,
	test,
	unlock,
	watchCsp,
} from './helpers';

// Three accounts, one organisation with account recovery: A (owner), B (a
// member who forgets the master password), C (an admin with the org key who
// is removed). B asks through the twin server with mail (see
// playwright.config.ts), so that the recovery mails reach maildev:
// `wirevault_maildev` must run (`docker compose up -d` starts it, and so does
// the `wirevault_e2e` run through `depends_on`).
const THIRD = 'third@example.test';
const ORG = 'Recovery-Org-Marker';
const ORG_VAULT = 'Recovery-Org-Vault';
const ORG_ITEM = 'Recovery-Org-Item';
const PRIVATE_ITEM = 'Recovery-Private-Item';
const FOLDER = 'Recovery-Folder';
const MAIL_SERVER = 'http://localhost:8090';
const MAILDEV = 'http://wirevault_maildev:1080';

// The core opens the wraps of the database rows here, as the clients do.
initSync({
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed path in the repo
	module: readFileSync(
		new URL('../../../packages/core-wasm/pkg/core_bg.wasm', import.meta.url)
	),
});

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let contexts: BrowserContext[] = [];
let a: Page;
let b: Page;
let c: Page;
let orgId = '';
// B's codes of the first account key, for the restore.
let codesB: string[] = [];
// The fingerprint of B's new key, as the wait view shows it.
let fingerprintB = '';
// The org key before C's removal, opened from A's rows.
let oldOrgKey: { handle: number; keyId: number };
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
	lockAll();
});

const group = (page: Page) => page.getByTestId(`group-${orgId}`);
const vaultButton = (page: Page, name: string) =>
	group(page).getByRole('button', { name });
const codeList = (page: Page) => page.locator('ul.font-mono li').first();

// Reload locks the vault; unlocking syncs, which also fulfils key requests
// and sets up the recovery wrap.
async function reopenHome(page: Page, password = MASTER_PASSWORD) {
	await page.goto('/');
	await unlock(page, password);
	await expect(page.getByTestId('new-item')).toBeVisible();
}
async function openOrg(page: Page) {
	await page.getByRole('link', { name: 'Organisations' }).click();
	await page.getByRole('link', { name: ORG }).click();
	await expect(page.getByRole('heading', { name: ORG })).toBeVisible();
}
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

// The owner invites by link (no SMTP on the main e2e server); the invitee
// registers through it, sets up keys (codes kept) and joins.
async function invite(email: string, role: 'admin' | 'member') {
	await a.getByTestId('invite-email').fill(email);
	await a.getByTestId('invite-role').selectOption(role);
	await a.getByTestId('invite-submit').click();
	const text = await a.getByTestId(`invitation-${email}`).innerText();
	return /\S*\/invite\/org\/\S+/.exec(text)![0];
}
async function join(page: Page, inviteLink: string) {
	await page.goto(inviteLink);
	await expect(page.getByTestId('invite-summary')).toContainText(ORG);
	await pace();
	await page
		.getByLabel('Login password', { exact: true })
		.fill(LOGIN_PASSWORD);
	await page
		.getByRole('button', { name: 'Create account', exact: true })
		.click();
	await expect(page).toHaveURL(/\/master-password\?to=/);
	await page
		.getByLabel('Master password', { exact: true })
		.fill(MASTER_PASSWORD);
	await page.getByLabel('Repeat master password').fill(MASTER_PASSWORD);
	await page.getByRole('button', { name: 'Set master password' }).click();
	await expect(page).toHaveURL(/\/recovery-codes/);
	const codes = await page.locator('ul.font-mono li').allInnerTexts();
	await page.getByText('I have stored the codes safely').click();
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect(page).toHaveURL(/\/invite\/org\//);
	await page.getByTestId('invite-join').click();
	await expect(page).toHaveURL(`http://localhost:8080/orgs/${orgId}`);
	// The next unlock's sync creates the membership key.
	await reopenHome(page);
	return codes;
}

type MembershipRow = {
	memberId: string;
	keyId: number;
	publicKey: Buffer;
	recoveryWrap: string | null;
	recoveryOrgKeyId: number | null;
	stale: number;
};
async function membershipKey(email: string) {
	const [key] = await query<MembershipRow>(
		`SELECT k.memberId, k.keyId, k.publicKey, k.recoveryWrap,
			k.recoveryOrgKeyId, k.stale
		FROM MembershipKey k JOIN User u ON u.id = k.userId
		WHERE u.email = ? AND k.orgId = ?`,
		[email, orgId]
	);
	return key;
}
async function orgKeyRow() {
	const [key] = await query<{ keyId: number; stale: number }>(
		'SELECT keyId, stale FROM OrgKey WHERE orgId = ?',
		[orgId]
	);
	return key;
}
async function userId(email: string) {
	const [user] = await query<{ id: string }>(
		'SELECT id FROM User WHERE email = ?',
		[email]
	);
	return user.id;
}

// The org key as A's client opens it, from the rows in the database: A's
// password wrap, A's membership key, A's org key grant.
async function openOrgKey() {
	const [account] = await query<{
		userId: string;
		keyId: number;
		publicKey: Buffer;
		kdfSalt: Buffer;
		kdfParams: string | { m: number; t: number; p: number };
		envelope: string;
	}>(
		`SELECT k.userId, k.keyId, k.publicKey, w.kdfSalt, w.kdfParams,
			w.envelope
		FROM UserKeys k JOIN User u ON u.id = k.userId
		JOIN UserKeyWrap w ON w.userId = k.userId AND w.keyId = k.keyId
		WHERE u.email = ? AND w.type = 'password' AND w.state = 'active'`,
		[ADMIN]
	);
	const user = unlockAccount(
		account.userId,
		account.keyId,
		'password',
		MASTER_PASSWORD,
		{
			kdfSalt: account.kdfSalt,
			kdfParams:
				typeof account.kdfParams === 'string'
					? (JSON.parse(account.kdfParams) as {
							m: number;
							t: number;
							p: number;
						})
					: account.kdfParams,
			envelope: account.envelope,
		},
		account.publicKey
	);
	const [grant] = await query<{
		memberId: string;
		keyId: number;
		privateWrap: string;
		orgKeyId: number;
		envelope: string;
	}>(
		`SELECT k.memberId, k.keyId, k.privateWrap, g.keyId AS orgKeyId,
			g.envelope
		FROM MembershipKey k JOIN OrgKeyGrant g ON g.memberId = k.memberId
		JOIN OrgKey o ON o.orgId = k.orgId AND o.keyId = g.keyId
		WHERE k.userId = ? AND k.orgId = ?`,
		[account.userId, orgId]
	);
	const membership = unwrapMembershipKey(
		user,
		grant.privateWrap,
		account.userId,
		orgId,
		grant.keyId
	);
	const handle = unwrapOrgKey(
		membership,
		grant.envelope,
		orgId,
		grant.orgKeyId,
		grant.memberId
	);
	releaseKey(user);
	releaseKey(membership);
	return { handle, keyId: grant.orgKeyId };
}
// The public key of the membership key in `key`'s recovery wrap.
function openRecoveryWrap(
	orgKey: { handle: number; keyId: number },
	key: MembershipRow
) {
	const handle = unwrapMembershipRecovery(
		orgKey.handle,
		key.recoveryWrap!,
		orgId,
		orgKey.keyId,
		key.memberId,
		key.keyId
	);
	try {
		return Buffer.from(publicKeyOf(handle));
	} finally {
		releaseKey(handle);
	}
}

// The mails maildev caught that are not in `seen` (ids).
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

test('A creates the organisation with a shared org vault; B joins as member and C as admin with the org key', async () => {
	await a.goto('/');
	await expect(a).toHaveURL(/\/setup$/);
	await submitCredentials(a, ADMIN, 'Create account');
	await setMasterPassword(a, MASTER_PASSWORD);
	await readCodesAndContinue(a);

	await a.getByRole('link', { name: 'Organisations' }).click();
	await a.getByTestId('org-name').fill(ORG);
	await a.getByTestId('org-create').click();
	await expect(a).toHaveURL(/\/orgs\/[^/]+$/);
	orgId = a.url().split('/').pop()!;
	// The org key is made in the background; wait for it before inviting.
	await a.getByRole('tab', { name: 'Settings' }).click();
	await expect(
		a.locator('[data-testid=fingerprint]:visible').first()
	).toHaveText(/^[0-9a-f ]{39}$/);
	await a.getByRole('tab', { name: 'Invitations' }).click();
	const linkB = await invite(GUEST, 'member');
	const linkC = await invite(THIRD, 'admin');
	codesB = await join(b, linkB);
	await join(c, linkC);

	// A's next unlock hands C the org key.
	await reopenHome(a);
	await expect
		.poll(
			async () =>
				(
					await query<{ n: number }>(
						`SELECT COUNT(*) AS n FROM OrgKeyGrant g
						JOIN Member m ON m.id = g.memberId
						JOIN User u ON u.id = m.userId WHERE u.email = ?`,
						[THIRD]
					)
				)[0].n,
			{ timeout: 30_000 }
		)
		.toBe(1);

	// An org vault with an item, shared with B for reading.
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(ORG_VAULT);
	await a.getByTestId('vault-submit').click();
	await vaultButton(a, ORG_VAULT).click();
	await newItem(a, 'login', ORG_ITEM);
	await save(a);
	await a.getByTestId('vault-share').click();
	await a
		.getByRole('dialog')
		.locator('li', { hasText: GUEST })
		.getByRole('button', { name: 'Add' })
		.click();
	await expect(
		a
			.getByRole('dialog')
			.locator('li', { hasText: GUEST })
			.getByTestId('grant-role')
	).toHaveValue('read');
	await a.keyboard.press('Escape');
	await reopenHome(b);
	await expect(vaultButton(b, ORG_VAULT)).toBeVisible();
});

test('A turns recovery on; B sees the notice and its recovery wrap is in the database', async () => {
	await openOrg(a);
	await a.getByRole('tab', { name: 'Settings' }).click();
	await a.getByText('Account recovery', { exact: true }).click();
	await reauthIfAsked(a, a.getByTestId('recovery-notice'));

	// B's next unlock wraps its membership key to the org key.
	await expect(async () => {
		await reopenHome(b);
		await openOrg(b);
		await expect(b.getByTestId('recovery-notice')).toBeVisible();
		await expect(b.getByTestId('recovery-state')).toHaveText('set up', {
			timeout: 1_000,
		});
	}).toPass({ timeout: 60_000 });
	await shot(b, 'recovery-notice');

	const key = await membershipKey(GUEST);
	expect(key.recoveryWrap).toMatch(/^wv1\.x25519-xc20p\./);
	expect(key.recoveryOrgKeyId).toBe((await orgKeyRow()).keyId);
});

test('B with a private item in a folder forgets the master password and asks the org; the mails reach B, A and C', async () => {
	await reopenHome(b);
	await b.getByTestId('folder-new').click();
	await b.getByTestId('folder-name').fill(FOLDER);
	await b.getByTestId('folder-submit').click();
	await expect(b.getByRole('treeitem', { name: FOLDER })).toBeVisible();
	await newItem(b, 'login', PRIVATE_ITEM);
	await save(b);
	await b.getByTestId('item-folder').selectOption({ label: FOLDER });
	await b.getByRole('treeitem', { name: FOLDER }).click();
	await expect(row(b, PRIVATE_ITEM)).toBeVisible();

	// A fresh sign-in: the twin server cannot ask again (with mail it signs in
	// verified addresses only).
	await b.context().clearCookies();
	await b.goto('/login');
	await submitCredentials(b, GUEST, 'Sign in');
	await expect(b).toHaveURL(/\/unlock$/);
	const seen = (await newMails()).map((m) => m.id);

	await b.goto(`${MAIL_SERVER}/unlock`);
	await b.getByRole('link', { name: /Use a recovery code/ }).click();
	await b.getByRole('button', { name: 'Through an organisation' }).click();
	await expect(b.getByTestId('recovery-choice')).toContainText(ORG);
	await b.getByLabel('New master password').fill(NEW_MASTER_PASSWORD);
	await b.getByLabel('Repeat master password').fill(NEW_MASTER_PASSWORD);
	await b.getByRole('button', { name: 'Request recovery' }).click();
	await expect(codeList(b)).toBeVisible();
	await b.getByText('I have stored the codes safely').click();
	await b.getByRole('button', { name: 'Continue' }).click();
	await expect(b).toHaveURL(`${MAIL_SERVER}/recovery-wait`);
	await expect(b.getByTestId('recovery-org')).toContainText(
		`${ORG}: requested`
	);
	fingerprintB = (await b.getByTestId('fingerprint').innerText()).trim();
	expect(fingerprintB).toMatch(/^[0-9a-f ]{39}$/);
	await shot(b, 'recovery-wait');

	// "Was that you?" to B; the request with the fingerprint to everyone
	// holding the org key.
	await expect
		.poll(
			async () =>
				(await newMails(seen))
					.map((m) => `${m.to[0].address}: ${m.subject}`)
					.sort(),
			{ timeout: 30_000 }
		)
		.toEqual([
			`${ADMIN}: A member asks to recover their account`,
			`${GUEST}: Account recovery requested`,
			`${THIRD}: A member asks to recover their account`,
		]);
	for (const mail of await newMails(seen)) {
		if (mail.to[0].address !== GUEST)
			expect(mail.html).toContain(fingerprintB);
	}
});

test('A approves after comparing the fingerprint; B unlocks with the new password, sees the org vault and the private vault as locked', async () => {
	await reopenHome(a);
	await openOrg(a);
	const request = a.getByTestId('recovery-request');
	await expect(request).toContainText(GUEST);
	await expect(request.getByTestId('fingerprint')).toHaveText(fingerprintB);
	await shot(a, 'recovery-request');
	await request.getByRole('button', { name: 'Approve' }).click();
	await a
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Approve' })
		.click();
	await reauthIfAsked(a, a.getByText('No open requests.'));

	// The wait view checks on load and sends B to the unlock page.
	await b.reload();
	await expect(b).toHaveURL(`${MAIL_SERVER}/unlock?recovered=1`);
	await reopenHome(b, NEW_MASTER_PASSWORD);
	await vaultButton(b, ORG_VAULT).click();
	await row(b, ORG_ITEM).click();
	await expect(b.getByTestId('item-detail')).toBeVisible();
	await expect(b.getByTestId('locked-vault')).toHaveText(
		/Private vault \(1 items\)/
	);
	await expect(row(b, PRIVATE_ITEM)).toHaveCount(0);
	await shot(b, 'locked-vaults');
});

test('B restores with an old recovery code: the private vault, its item and the folder are back, the sealed key is gone', async () => {
	await link(b, 'All items').click();
	const restore = b.getByTestId('locked-restore');
	await restore
		.getByLabel('Old master password or old recovery code')
		.fill(codesB[0]);
	await restore.getByRole('button', { name: 'Restore' }).click();
	await reauthIfAsked(b, row(b, PRIVATE_ITEM));
	await expect(b.getByTestId('locked-vaults')).toHaveCount(0);

	// Also after a new unlock, in its folder.
	await reopenHome(b, NEW_MASTER_PASSWORD);
	await b.getByRole('treeitem', { name: FOLDER }).click();
	await expect(row(b, PRIVATE_ITEM)).toBeVisible();
	await expect(b.getByTestId('locked-vaults')).toHaveCount(0);
	const id = await userId(GUEST);
	expect(
		await query('SELECT keyId FROM InactiveUserKey WHERE userId = ?', [id])
	).toEqual([]);
	expect(
		await query(
			"SELECT id FROM UserKeyWrap WHERE userId = ? AND state <> 'active'",
			[id]
		)
	).toEqual([]);
});

test('A removes C: after the next unlock of A and B the org key, the membership keys and the org vault are rotated; the old org key does not open the new recovery wrap', async () => {
	// The org key C held, and it opens B's recovery wrap so far.
	oldOrgKey = await openOrgKey();
	expect(openRecoveryWrap(oldOrgKey, await membershipKey(GUEST))).toEqual(
		(await membershipKey(GUEST)).publicKey
	);

	await reopenHome(a);
	await openOrg(a);
	await a.getByTestId(`member-${THIRD}`).getByTestId('member-remove').click();
	await a
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Remove', exact: true })
		.click();
	await expect(a.getByTestId(`member-${THIRD}`)).toHaveCount(0);

	// A rotates its own membership key, then the org key and the vault; B
	// its membership key (without a recovery wrap while the org key is
	// stale, the wrap follows after the rekey). B's rotation may mark the
	// vault once more (a second round): polled from both sides.
	await expect(async () => {
		await reopenHome(a);
		await reopenHome(b, NEW_MASTER_PASSWORD);
		expect(await orgKeyRow()).toEqual({ keyId: 2, stale: 0 });
		for (const email of [ADMIN, GUEST]) {
			const key = await membershipKey(email);
			expect(key).toMatchObject({
				keyId: 2,
				stale: 0,
				recoveryOrgKeyId: 2,
			});
			expect(key.recoveryWrap).toBeTruthy();
		}
		const [vault] = await query<{ keyVersion: number; keyStale: number }>(
			'SELECT keyVersion, keyStale FROM Vault WHERE ownerOrgId = ?',
			[orgId]
		);
		expect(vault.keyStale).toBe(0);
		expect(vault.keyVersion).toBeGreaterThanOrEqual(2);
	}).toPass({ timeout: 120_000 });

	// The new org key opens B's new recovery wrap, the old one does not.
	const key = await membershipKey(GUEST);
	expect(openRecoveryWrap(await openOrgKey(), key)).toEqual(key.publicKey);
	for (const keyId of [1, 2]) {
		expect(() =>
			openRecoveryWrap({ handle: oldOrgKey.handle, keyId }, key)
		).toThrow('DECRYPT_FAILED');
	}

	// B still reads the org vault.
	await reopenHome(b, NEW_MASTER_PASSWORD);
	await vaultButton(b, ORG_VAULT).click();
	await row(b, ORG_ITEM).click();
	await expect(b.getByTestId('item-detail')).toBeVisible();
});

test('B renews the account key in the settings; a second session of B locks itself on its next write', async ({
	browser,
}) => {
	// A fresh session for the rotation, and a second one that stays unlocked.
	await b.context().clearCookies();
	await b.goto('/login');
	await submitCredentials(b, GUEST, 'Sign in');
	await unlock(b, NEW_MASTER_PASSWORD);
	await expect(b.getByTestId('new-item')).toBeVisible();
	const context = await browser.newContext();
	contexts.push(context);
	const b2 = await context.newPage();
	await watchCsp(b2, csp);
	await b2.goto('/login');
	await submitCredentials(b2, GUEST, 'Sign in');
	await unlock(b2, NEW_MASTER_PASSWORD);
	await expect(b2.getByTestId('new-item')).toBeVisible();

	const id = await userId(GUEST);
	const keyId = async () =>
		(
			await query<{ keyId: number }>(
				'SELECT keyId FROM UserKeys WHERE userId = ?',
				[id]
			)
		)[0].keyId;
	const before = await keyId();
	await b.getByRole('link', { name: 'Settings' }).click();
	const form = b.getByTestId('account-key-form');
	await form
		.getByLabel('Master password', { exact: true })
		.fill(NEW_MASTER_PASSWORD);
	await form.getByRole('button', { name: 'Renew account key' }).click();
	await reauthIfAsked(b, codeList(b));
	await readCodesAndContinue(b);
	expect(await keyId()).toBe(before + 1);

	// The second session still holds the old key: its write is refused and
	// it locks with the hint.
	await newItem(b2, 'note', 'Second-Session-Item');
	await b2.getByTestId('save').click();
	await expect(b2).toHaveURL(/\/unlock/);
	await expect(b2.getByTestId('key-changed')).toBeVisible();
	await shot(b2, 'key-changed');
	await unlock(b2, NEW_MASTER_PASSWORD);
	await expect(b2.getByTestId('new-item')).toBeVisible();
	await expect(row(b2, 'Second-Session-Item')).toHaveCount(0);
	await expect(row(b2, PRIVATE_ITEM)).toBeVisible();
});
