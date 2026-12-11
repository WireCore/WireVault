import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
	expect,
	type Browser,
	type BrowserContext,
	type Page,
} from '@playwright/test';
import { assertE2eDatabase, query } from './database';
import {
	ADMIN,
	LOGIN_PASSWORD,
	MASTER_PASSWORD,
	authTimes,
	newItem,
	pace,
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

// The provisioner end to end: the admin sets it up with the CLI built in
// wirevault_dev, a new member gets the team key from it while no web client
// that holds the key is open, and removing it stops the running process.
const MEMBER = 'member@example.test';
const ORG = 'Provisioner-Org-Marker';
const TEAM = 'Ops';
const VAULT = 'Ops-Vault-Marker';
const ITEM = 'Ops-Item-Marker';
const SERVER = 'http://localhost:8080';
// The volume cargo_target of wirevault_dev, mounted into wirevault_e2e.
const BIN = resolve('../../target/release/wirevault');

test.describe.configure({ mode: 'serial' });
test.setTimeout(150_000);

let contexts: BrowserContext[] = [];
let a: Page;
let orgId = '';
let teamId = '';
let token = '';
let provisionerMemberId = '';
let memberId = '';
let dir = '';
let keyFile = '';
let runner: ChildProcess | undefined;
let output = '';
let exited: Promise<number | null>;
const csp: string[] = [];

async function newPage(browser: Browser) {
	const context = await browser.newContext();
	contexts.push(context);
	const page = await context.newPage();
	await watchCsp(page, csp);
	return page;
}

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	if (!existsSync(BIN)) {
		throw new Error(
			`${BIN} is missing: build it in wirevault_dev first (cargo build --release --locked -p wirevault-cli).`
		);
	}
	authTimes.push(Date.now(), Date.now());
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	dir = mkdtempSync(join(tmpdir(), 'wirevault-provisioner-'));
	keyFile = join(dir, 'provisioner.json');
	a = await newPage(browser);
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	runner?.kill('SIGKILL');
	for (const context of contexts) await context.close();
	contexts = [];
	rmSync(dir, { recursive: true, force: true });
});

const group = (page: Page) => page.getByTestId(`group-${orgId}`);
const provisionerRow = (page: Page) =>
	page.locator('[data-testid^="member-provisioner-"]');

async function reopenHome(page: Page) {
	await page.goto('/');
	await unlock(page, MASTER_PASSWORD);
	await expect(page.getByTestId('new-item')).toBeVisible();
}
async function openOrg(page: Page) {
	await page.getByRole('link', { name: 'Organisations' }).click();
	await page.getByRole('link', { name: ORG }).click();
	await expect(page.getByRole('heading', { name: ORG })).toBeVisible();
}
async function openTeam(page: Page) {
	await openOrg(page);
	await page.getByRole('tab', { name: 'Teams' }).click();
	await page.getByRole('button', { name: TEAM, exact: true }).click();
	await expect(page.getByTestId('team-name')).toHaveText(TEAM);
}

test('the admin creates the organisation, the team Ops with a vault, and the provisioner', async () => {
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
	// The org key is made in the background.
	await a.getByRole('tab', { name: 'Settings' }).click();
	await expect(
		a.locator('[data-testid=fingerprint]:visible').first()
	).toHaveText(/^[0-9a-f ]{39}$/);

	await a.getByRole('tab', { name: 'Teams' }).click();
	await a.getByTestId('team-create-name').fill(TEAM);
	await a.getByTestId('team-create').click();
	await expect(a.getByTestId('team-name')).toHaveText(TEAM);
	const teams = (await (
		await a.request.get(`/api/v1/orgs/${orgId}/teams`)
	).json()) as { id: string; name: string }[];
	teamId = teams.find((t) => t.name === TEAM)!.id;

	// An org vault with one item, granted to Ops.
	await reopenHome(a);
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT);
	await a.getByTestId('vault-submit').click();
	await group(a).getByRole('button', { name: VAULT }).click();
	await newItem(a, 'login', ITEM);
	await save(a);
	await a.getByTestId('vault-share').click();
	const dialog = a.getByRole('dialog');
	await dialog
		.locator('li', { hasText: `${TEAM} (Team)` })
		.getByRole('button', { name: 'Add' })
		.click();
	await expect(dialog.locator('[data-testid^="grant-team-"]')).toBeVisible();
	await a.keyboard.press('Escape');

	await openOrg(a);
	await a.getByRole('tab', { name: 'Settings' }).click();
	await a.getByTestId('provisioner-create').click();
	const command = await a.getByTestId('provisioner-command').innerText();
	expect(command).toContain(`--server ${SERVER} `);
	token = /--token (wvsetup_\S+)/.exec(command)![1];
});

test('init writes the key file and prints the fingerprint the member list shows', async () => {
	const out = execFileSync(
		BIN,
		[
			'provision',
			'init',
			'--server',
			SERVER,
			'--token',
			token,
			'--key-file',
			keyFile,
		],
		{ encoding: 'utf8' }
	);
	const fingerprint = /membership key fingerprint ([0-9a-f ]{39})/.exec(
		out
	)![1];
	provisionerMemberId = /member=(\S+)/.exec(out)![1];
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp file
	expect(statSync(keyFile).mode & 0o777).toBe(0o600);

	await reopenHome(a);
	await openOrg(a);
	await expect(provisionerRow(a).getByTestId('member-service')).toHaveText(
		'Service'
	);
	await expect(provisionerRow(a).getByTestId('fingerprint')).toHaveText(
		fingerprint
	);
	// Never in "All members": only in the teams the admin adds it to.
	const inAll = await query(
		`SELECT m.id FROM TeamMember tm JOIN Team t ON t.id = tm.teamId
		JOIN Member m ON m.userId = tm.userId AND m.organizationId = t.organizationId
		WHERE t.kind = 'all' AND t.organizationId = ?`,
		[orgId]
	);
	expect(inAll).toHaveLength(1);
	expect(inAll).not.toContainEqual({ id: provisionerMemberId });
});

test("the admin adds the provisioner to Ops and the admin's client hands it the team key", async () => {
	await reopenHome(a);
	await openTeam(a);
	await a.getByTestId(`tm-add-${provisionerMemberId}`).click();
	await expect(a.getByTestId(`tm-${provisionerMemberId}`)).toBeVisible();
	// The next unlock fulfils its team_key request.
	await reopenHome(a);
	await openTeam(a);
	await expect(
		a.getByTestId(`tm-${provisionerMemberId}`).getByTestId('tm-status')
	).toHaveText('ready');
});

test('a new member joins and gets into Ops without a membership key, then the admin signs out', async ({
	browser,
}) => {
	await reopenHome(a);
	await openOrg(a);
	await a.getByRole('tab', { name: 'Invitations' }).click();
	await a.getByTestId('invite-email').fill(MEMBER);
	await a.getByTestId('invite-role').selectOption('member');
	await a.getByTestId('invite-submit').click();
	const text = await a.getByTestId(`invitation-${MEMBER}`).innerText();
	const inviteLink = /\S*\/invite\/org\/\S+/.exec(text)![0];

	// Accepting needs the key proof (K-PR), so the member joins in a browser,
	// but its client never creates the membership key: nobody can hand it a
	// team key until its next sign-in.
	const m = await newPage(browser);
	await m.route('**/api/v1/orgs/*/membership-key**', (route) =>
		route.abort()
	);
	await m.goto(inviteLink);
	await expect(m.getByTestId('invite-summary')).toContainText(ORG);
	await pace();
	await m.getByLabel('Login password', { exact: true }).fill(LOGIN_PASSWORD);
	await m
		.getByRole('button', { name: 'Create account', exact: true })
		.click();
	await expect(m).toHaveURL(/\/master-password\?to=/);
	await m
		.getByLabel('Master password', { exact: true })
		.fill(MASTER_PASSWORD);
	await m.getByLabel('Repeat master password').fill(MASTER_PASSWORD);
	await m.getByRole('button', { name: 'Set master password' }).click();
	await expect(m).toHaveURL(/\/recovery-codes/);
	await m.getByText('I have stored the codes safely').click();
	await m.getByRole('button', { name: 'Continue' }).click();
	await m.getByTestId('invite-join').click();
	await expect(m).toHaveURL(`${SERVER}/orgs/${orgId}`);
	await m.context().close();

	const members = (await (
		await a.request.get(`/api/v1/orgs/${orgId}/members`)
	).json()) as { memberId: string; email: string; key: unknown }[];
	const member = members.find((x) => x.email === MEMBER)!;
	expect(member.key).toBeNull();
	memberId = member.memberId;

	// The web offers no "Add" for a member without a membership key; the
	// server takes it and makes the team_key request once the key exists.
	const added = await a.request.post(`/api/v1/teams/${teamId}/members`, {
		data: { memberId },
	});
	expect(added.ok()).toBe(true);
	expect(
		await query('SELECT id FROM KeyRequest WHERE memberId = ?', [memberId])
	).toEqual([]);

	await reopenHome(a);
	await a.getByRole('link', { name: 'Settings' }).click();
	await a.locator('footer').getByRole('button', { name: 'Sign out' }).click();
	await expect(a).toHaveURL(/\/login$/);
});

test('with only the provisioner running, the member signs in and opens the Ops vault within 30 s', async ({
	browser,
}) => {
	runner = spawn(BIN, [
		'provision',
		'--key-file',
		keyFile,
		'--interval',
		'2',
	]);
	runner.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()));
	runner.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()));
	exited = new Promise((done) => runner!.on('exit', (code) => done(code)));

	const m = await newPage(browser);
	await signIn(m, MEMBER);
	await unlock(m, MASTER_PASSWORD);
	await expect(m.getByTestId('new-item')).toBeVisible();
	await expect(async () => {
		await reopenHome(m);
		await expect(group(m).getByRole('button', { name: VAULT })).toBeVisible(
			{ timeout: 1_000 }
		);
	}).toPass({ timeout: 30_000 });
	await group(m).getByRole('button', { name: VAULT }).click();
	await row(m, ITEM).click();
	await expect(m.getByTestId('item-detail')).toBeVisible();

	await expect
		.poll(() => output)
		.toContain(`confirmed team_key team=${teamId} member=${memberId}`);
	// The member's own client could not have done it: it has no team key.
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp file
	const { userId } = JSON.parse(readFileSync(keyFile, 'utf8')) as {
		userId: string;
	};
	expect(
		await query(
			`SELECT actorUserId FROM AuditEvent WHERE action = 'keyrequest.fulfill'
			AND JSON_VALUE(data, '$.kind') = 'team_key'
			AND JSON_VALUE(data, '$.memberId') = ? AND JSON_VALUE(data, '$.teamId') = ?`,
			[memberId, teamId]
		)
	).toEqual([{ actorUserId: userId }]);
});

test('the admin removes the provisioner and the running process ends with exit code 3', async () => {
	await signIn(a, ADMIN);
	await unlock(a, MASTER_PASSWORD);
	await expect(a.getByTestId('new-item')).toBeVisible();
	await openOrg(a);
	await provisionerRow(a).getByTestId('member-remove').click();
	await a
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Remove', exact: true })
		.click();
	await expect(provisionerRow(a)).toHaveCount(0);

	const code = await Promise.race([
		exited,
		new Promise((r) => setTimeout(() => r('timeout'), 30_000)),
	]);
	expect(code, output).toBe(3);
});
