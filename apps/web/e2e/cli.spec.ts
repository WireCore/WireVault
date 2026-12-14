import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	MASTER_PASSWORD,
	begin,
	createOrg,
	newItem,
	openOrg,
	quietStart,
	row,
	save,
	test,
	watchCsp,
} from './helpers';

// The CLI built in wirevault_dev against the web app: sign-in through
// /connect-cli (paste mode), unlock, read, run, inject and item create in the
// standalone mode, the headless SSH agent with OpenSSH, and an automation
// account made in the web app, read through its token until it is revoked.
const ORG = 'Cli-Org-Marker';
const VAULT = 'Cli-Vault-Marker';
const ITEM = 'Cli-Item-Marker';
const SECRET = 'Cli-Secret-7f3Kq9wZ';
const MADE = 'Cli-Made-Marker';
const MADE_SECRET = 'Cli-Made-Secret-2Hd8';
const KEY = 'Cli-Key-Marker';
const BOT = 'Cli-Bot-Marker';
const SERVER = 'http://localhost:8080';
const REF = `wv://${ORG}/${VAULT}/${ITEM}/password`;
const CONCEALED = '<concealed by WireVault>';
// The volume cargo_target of wirevault_dev, mounted into wirevault_e2e.
const BIN = resolve('../../target/release/wirevault');

test.describe.configure({ mode: 'serial' });
test.setTimeout(150_000);

let context: BrowserContext;
let a: Page;
let orgId = '';
let dir = '';
let session = '';
let token = '';
const csp: string[] = [];
const children: ChildProcess[] = [];

type Result = { code: number | null; out: string; err: string };

// Started with a home of its own: no keyring (no session bus), no desktop
// app (its runtime folder is empty), so the standalone mode.
function start(args: string[], env: Record<string, string> = {}) {
	const child = spawn(BIN, args, {
		cwd: dir,
		env: {
			PATH: process.env.PATH,
			HOME: dir,
			XDG_CONFIG_HOME: join(dir, 'config'),
			XDG_RUNTIME_DIR: join(dir, 'run'),
			...env,
		},
	});
	children.push(child);
	const result: Result = { code: null, out: '', err: '' };
	child.stdout.on('data', (d: Buffer) => (result.out += d.toString()));
	child.stderr.on('data', (d: Buffer) => (result.err += d.toString()));
	const done = new Promise<Result>((r) =>
		child.on('exit', (code) => r({ ...result, code }))
	);
	return { child, result, done };
}

function cli(args: string[], env: Record<string, string> = {}, input = '') {
	const { child, done } = start(args, env);
	child.stdin.end(input);
	return done;
}

// A file in the test's temp folder; returns its path.
function put(name: string, text: string) {
	const path = join(dir, name);
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp file
	writeFileSync(path, text);
	return path;
}

const unlocked = () => ({ WIREVAULT_SESSION: session });
const group = (page: Page) => page.getByTestId(`group-${orgId}`);

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	if (!existsSync(BIN)) {
		throw new Error(
			`${BIN} is missing: build it in wirevault_dev first (cargo build --release --locked -p wirevault-cli).`
		);
	}
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	dir = mkdtempSync(join(tmpdir(), 'wirevault-cli-'));
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp folder
	mkdirSync(join(dir, 'run'), { mode: 0o700 });
	context = await browser.newContext();
	a = await context.newPage();
	await watchCsp(a, csp);
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	for (const child of children) child.kill('SIGKILL');
	await context.close();
	rmSync(dir, { recursive: true, force: true });
});

test('the admin makes an org vault with a login and an SSH key in the web app', async () => {
	orgId = await createOrg(a, ORG);
	await begin(a);
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT);
	await a.getByTestId('vault-submit').click();
	await group(a).getByRole('button', { name: VAULT }).click();
	await newItem(a, 'login', ITEM);
	await a.getByTestId('value-username').fill('db-user');
	await a.getByTestId('value-password').fill(SECRET);
	await save(a);
	await newItem(a, 'sshKey', KEY);
	await a.getByTestId('ssh-generate').click();
	await expect(a.getByText(/Fingerprint: SHA256:/)).toBeVisible();
	await save(a);
});

test('login --no-browser takes the code /connect-cli shows after the click', async () => {
	const login = start(['login', '--no-browser', '--server', SERVER]);
	const connectPage = /http:\/\/\S+\/connect-cli\?\S+/;
	await expect.poll(() => login.result.err).toMatch(connectPage);
	const url = connectPage.exec(login.result.err)![0];
	expect(url).toContain('mode=paste');
	await a.goto(url);
	await a.getByTestId('connect-cli').click();
	const code = (await a.getByTestId('connect-code').innerText()).trim();
	login.child.stdin.end(`${code}\n`);
	const { code: exit, err } = await login.done;
	expect(exit, err).toBe(0);
	expect(err).toContain(`Signed in to ${SERVER}`);
	// No keyring in the container: the token file, with a warning.
	expect(err).toContain('no usable keyring');
});

test('unlock prints the session key; read prints exactly the value', async () => {
	const unlock = await cli(
		['unlock', '--password-stdin', '--raw'],
		{},
		`${MASTER_PASSWORD}\n`
	);
	expect(unlock.code, unlock.err).toBe(0);
	session = unlock.out.trim();
	expect(session).toMatch(/^[\w-]{43}$/);

	const read = await cli(['read', REF], unlocked());
	expect(read.code, read.err).toBe(0);
	// No line break: stdout is no terminal.
	expect(read.out).toBe(SECRET);

	const status = await cli(['status'], unlocked());
	expect(status.code, status.err).toBe(0);
});

test('run hands the value to the command, masks it in its output and passes its exit code', async () => {
	const envFile = put('app.env', `DB_PASSWORD=${REF}\n`);
	const run = await cli(
		[
			'run',
			'--env-file',
			envFile,
			'--',
			'sh',
			'-c',
			`printf '%s\\n' "$DB_PASSWORD"; test "$DB_PASSWORD" = '${SECRET}' && echo same; exit 7`,
		],
		unlocked()
	);
	expect(run.code, run.err).toBe(7);
	expect(run.out).toBe(`${CONCEALED}\nsame\n`);
	expect(run.out + run.err).not.toContain(SECRET);
});

test('inject writes the filled template with mode 0600', async () => {
	const template = put('config.tpl', `password: {{ ${REF} }}\n`);
	const output = join(dir, 'config.yml');
	const inject = await cli(
		['inject', '-i', template, '-o', output],
		unlocked()
	);
	expect(inject.code, inject.err).toBe(0);
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp file
	expect(readFileSync(output, 'utf8')).toBe(`password: ${SECRET}\n`);
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp file
	expect(statSync(output).mode & 0o777).toBe(0o600);
});

test('item create writes an item the web app opens', async () => {
	const create = await cli(
		[
			'item',
			'create',
			'--vault',
			`${ORG}/${VAULT}`,
			'--type',
			'login',
			'--title',
			MADE,
			'--field',
			'username=cli-user',
			'--field',
			'password=-',
		],
		unlocked(),
		`${MADE_SECRET}\n`
	);
	expect(create.code, create.err).toBe(0);
	expect(create.out.trim()).toMatch(/^[0-9a-f-]{36}$/);

	await begin(a);
	await group(a).getByRole('button', { name: VAULT }).click();
	await row(a, MADE).click();
	await expect(a.getByTestId('field-username')).toContainText('cli-user');

	const read = await cli(
		['read', `wv://${ORG}/${VAULT}/${MADE}/password`],
		unlocked()
	);
	expect(read.out).toBe(MADE_SECRET);
});

test('ssh-agent serves the named key to OpenSSH: ssh-add -L, sign and verify', async () => {
	const agent = start(
		['ssh-agent', '--key', `wv://${ORG}/${VAULT}/${KEY}`],
		unlocked()
	);
	await expect.poll(() => agent.result.out).toContain('SSH_AUTH_SOCK=');
	const sock = /export SSH_AUTH_SOCK=(\S+)/.exec(agent.result.out)![1];
	const ssh = (args: string[]) =>
		execFileSync(args[0], args.slice(1), {
			cwd: dir,
			env: { PATH: process.env.PATH, SSH_AUTH_SOCK: sock },
			encoding: 'utf8',
			stdio: 'pipe',
		});

	const listed = ssh(['ssh-add', '-L']).trim();
	expect(listed.split('\n')).toHaveLength(1);
	expect(listed).toMatch(new RegExp(`^ssh-ed25519 \\S+ ${KEY}$`));
	put('key.pub', `${listed}\n`);
	put('allowed', `tester ${listed}\n`);
	put('file', 'signed by the cli agent\n');
	ssh(['ssh-keygen', '-Y', 'sign', '-n', 'file', '-f', 'key.pub', 'file']);
	ssh([
		'sh',
		'-c',
		'ssh-keygen -Y verify -f allowed -I tester -n file -s file.sig < file',
	]);
	await expect.poll(() => agent.result.err).toContain(`signed with "${KEY}"`);

	agent.child.kill('SIGTERM');
	expect((await agent.done).code).toBe(0);
});

test('an automation account made in the web app reads with its token until it is revoked', async () => {
	await begin(a);
	await openOrg(a, ORG, 'Settings');
	await a.getByTestId('sa-create').click();
	await a.getByTestId('sa-name').fill(BOT);
	await a.getByTestId('sa-submit').click();
	token = (await a.getByTestId('sa-token').innerText()).trim();
	expect(token).toMatch(/^wvs_/);
	// Not copied: the confirmation's "Close" (not its close icon).
	await a.getByTestId('sa-done').click();
	await a
		.getByRole('alertdialog')
		.getByText('Close', { exact: true })
		.click();
	await expect(a.getByTestId('sa-token')).toHaveCount(0);

	// The org vault, read only, to the account.
	await begin(a);
	await group(a).getByRole('button', { name: VAULT }).click();
	await a.getByTestId('vault-share').click();
	const services = a.getByRole('dialog').getByTestId('share-services');
	await services
		.locator('li', { hasText: BOT })
		.getByRole('button', { name: 'Add' })
		.click();
	await expect(services.getByTestId('grant-remove')).toBeVisible();
	await a.keyboard.press('Escape');

	const asToken = { WIREVAULT_TOKEN: token, WIREVAULT_SERVER: SERVER };
	const read = await cli(['read', REF], asToken);
	expect(read.code, read.err).toBe(0);
	expect(read.out).toBe(SECRET);

	await begin(a);
	await openOrg(a, ORG, 'Settings');
	await a.getByTestId('sa-revoke').click();
	await a
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Revoke', exact: true })
		.click();
	await expect(a.getByTestId('sa-revoke')).toHaveCount(0);

	// 401 SA-TOK: exit code 3, nothing on stdout.
	const revoked = await cli(['read', REF], asToken);
	expect(revoked.code).toBe(3);
	expect(revoked.out).toBe('');
	expect(revoked.err).toContain('has expired or was revoked');
});

test('lock: the session key stops working, exit code 4', async () => {
	const lock = await cli(['lock'], unlocked());
	expect(lock.code, lock.err).toBe(0);
	const read = await cli(['read', REF], unlocked());
	expect(read.code).toBe(4);
	expect(read.out).toBe('');
});
