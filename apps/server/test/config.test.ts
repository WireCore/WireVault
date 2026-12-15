import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { assertConfig, startupLine } from '../src/lib/config';

const good = {
	databaseUrl: 'mysql://u:p@db/x',
	publicUrl: 'https://v.example',
	secret: 'x'.repeat(32),
};

afterEach(() => vi.unstubAllEnvs());

describe('assertConfig', () => {
	test('accepts a complete configuration', () => {
		expect(() => assertConfig(good)).not.toThrow();
	});
	test('refuses a missing PUBLIC_URL', () => {
		expect(() => assertConfig({ ...good, publicUrl: undefined })).toThrow(
			/PUBLIC_URL/
		);
	});
	test('refuses a short BETTER_AUTH_SECRET', () => {
		expect(() => assertConfig({ ...good, secret: 'x'.repeat(31) })).toThrow(
			/BETTER_AUTH_SECRET/
		);
		expect(() => assertConfig({ ...good, secret: undefined })).toThrow(
			/BETTER_AUTH_SECRET/
		);
	});
	test('needs SMTP_FROM when SMTP_HOST is set', () => {
		expect(() => assertConfig({ ...good, smtpHost: 'smtp' })).toThrow(
			/SMTP_FROM/
		);
		expect(() =>
			assertConfig({ ...good, smtpHost: 'smtp', smtpFrom: 'a@b' })
		).not.toThrow();
	});
});

describe('startup problems', () => {
	test('missing DATABASE_URL, PUBLIC_URL and BETTER_AUTH_SECRET: one line each', () => {
		const run = () =>
			assertConfig({ secret: undefined, publicUrl: undefined });
		expect(run).toThrow(
			'DATABASE_URL is missing\nPUBLIC_URL is missing\nBETTER_AUTH_SECRET is missing'
		);
	});
	test('PUBLIC_URL http://example.com is rejected; https and localhost pass', () => {
		const url = (publicUrl: string) => () =>
			assertConfig({ ...good, publicUrl });
		expect(url('http://example.com')).toThrow(
			/PUBLIC_URL must start with https/
		);
		expect(url('http://localhost.evil.com')).toThrow(/PUBLIC_URL/);
		expect(url('nonsense')).toThrow(/PUBLIC_URL/);
		for (const ok of [
			'https://v.example',
			'http://localhost',
			'http://localhost:8080',
			'http://127.0.0.1:80',
		]) {
			expect(url(ok)).not.toThrow();
		}
	});
	test('bad REGISTRATION and HIBP_MODE are reported together', async () => {
		vi.resetModules();
		vi.stubEnv('REGISTRATION', 'sometimes');
		vi.stubEnv('HIBP_MODE', 'maybe');
		const { assertConfig: check } = await import('../src/lib/config');
		// Default argument: the values `globals.ts` read from the environment.
		vi.stubEnv('PUBLIC_URL', 'https://v.example');
		expect(() => check()).toThrow(/HIBP_MODE[^]*REGISTRATION/);
	});
});

describe('AUTH_MODE and WireCloud settings', () => {
	const WIRECLOUD = {
		WIRECLOUD_URL: 'https://cloud.example/',
		WIRECLOUD_OIDC_CLIENT_ID: 'client',
		WIRECLOUD_OIDC_CLIENT_SECRET: 'secret',
	};
	// Every WireCloud setting empty unless given: the host may have some set.
	const load = async (env: Record<string, string>) => {
		vi.resetModules();
		for (const name of [
			'AUTH_MODE',
			'WIRECLOUD_URL',
			'WIRECLOUD_APP_URL',
			'WIRECLOUD_ISSUER',
			'WIRECLOUD_JWKS_URL',
			'WIRECLOUD_AUDIENCE',
			'WIRECLOUD_OIDC_ISSUER',
			'WIRECLOUD_OIDC_CLIENT_ID',
			'WIRECLOUD_OIDC_CLIENT_SECRET',
			'WIRECLOUD_OIDC_CLIENT_SECRET_FILE',
		]) {
			vi.stubEnv(name, env[name] ?? '');
		}
		const globals = await import('../src/globals');
		const { envProblems } = await import('../src/lib/env');
		return { globals, envProblems };
	};

	test('local without any WIRECLOUD_* setting is fine', async () => {
		const { globals, envProblems } = await load({});
		expect(globals.AUTH_MODE).toBe('local');
		expect(globals.isWireCloud()).toBe(false);
		expect(envProblems).toEqual([]);
	});
	test('an unknown AUTH_MODE is a problem', async () => {
		const { envProblems } = await load({ AUTH_MODE: 'foo' });
		expect(envProblems).toEqual([
			'AUTH_MODE must be one of local, wirecloud, got "foo"',
		]);
	});
	test('wirecloud without WIRECLOUD_URL is a problem', async () => {
		const { envProblems } = await load({
			...WIRECLOUD,
			AUTH_MODE: 'wirecloud',
			WIRECLOUD_URL: '',
		});
		expect(envProblems).toEqual([
			'WIRECLOUD_URL is missing (AUTH_MODE=wirecloud)',
		]);
	});
	test('wirecloud without the client id is a problem', async () => {
		const { envProblems } = await load({
			...WIRECLOUD,
			AUTH_MODE: 'wirecloud',
			WIRECLOUD_OIDC_CLIENT_ID: '',
		});
		expect(envProblems).toEqual([
			'WIRECLOUD_OIDC_CLIENT_ID is missing (AUTH_MODE=wirecloud)',
		]);
	});
	test('wirecloud without the client secret is a problem', async () => {
		const { envProblems } = await load({
			...WIRECLOUD,
			AUTH_MODE: 'wirecloud',
			WIRECLOUD_OIDC_CLIENT_SECRET: '',
		});
		expect(envProblems).toEqual([
			'WIRECLOUD_OIDC_CLIENT_SECRET is missing (AUTH_MODE=wirecloud)',
		]);
	});
	test('WIRECLOUD_APP_URL is used without a trailing slash', async () => {
		const { globals } = await load({
			...WIRECLOUD,
			AUTH_MODE: 'wirecloud',
			WIRECLOUD_APP_URL: 'https://app.cloud.example/',
		});
		expect(globals.WIRECLOUD_APP_URL).toBe('https://app.cloud.example');
	});
	test('wirecloud derives the other URLs, without trailing slashes', async () => {
		vi.stubEnv('PUBLIC_URL', 'https://vault.example/');
		const { globals, envProblems } = await load({
			...WIRECLOUD,
			AUTH_MODE: 'wirecloud',
		});
		expect(envProblems).toEqual([]);
		expect(globals.isWireCloud()).toBe(true);
		expect(globals.WIRECLOUD_URL).toBe('https://cloud.example');
		expect(globals.WIRECLOUD_APP_URL).toBe('https://cloud.example');
		expect(globals.WIRECLOUD_ISSUER).toBe('https://cloud.example');
		expect(globals.WIRECLOUD_JWKS_URL).toBe(
			'https://cloud.example/.well-known/jwks.json'
		);
		expect(globals.WIRECLOUD_AUDIENCE).toBe('https://vault.example');
		expect(globals.WIRECLOUD_OIDC_ISSUER).toBe(
			'https://cloud.example/api/auth'
		);
		expect(globals.WIRECLOUD_OIDC_CLIENT_SECRET).toBe('secret');
	});
	test('a separate issuer moves the JWKS with it', async () => {
		const { globals } = await load({
			...WIRECLOUD,
			AUTH_MODE: 'wirecloud',
			WIRECLOUD_ISSUER: 'http://wirecloud_backend:8080/',
			WIRECLOUD_AUDIENCE: 'http://vault.internal',
		});
		expect(globals.WIRECLOUD_JWKS_URL).toBe(
			'http://wirecloud_backend:8080/.well-known/jwks.json'
		);
		expect(globals.WIRECLOUD_AUDIENCE).toBe('http://vault.internal');
	});
});

describe('_FILE secrets', () => {
	const load = async () => {
		vi.resetModules();
		return import('../src/lib/env');
	};
	const file = (content: string) => {
		const path = join(mkdtempSync(join(tmpdir(), 'wv-')), 'secret');
		writeFileSync(path, content);
		return path;
	};
	test('a trailing newline is dropped', async () => {
		vi.stubEnv('BETTER_AUTH_SECRET_FILE', file('s3cret\n'));
		expect((await load()).secret('BETTER_AUTH_SECRET')).toBe('s3cret');
	});
	test('a missing file names the path, never content', async () => {
		vi.stubEnv('BETTER_AUTH_SECRET_FILE', '/nonexistent/secret');
		const env = await load();
		expect(env.secret('BETTER_AUTH_SECRET')).toBeUndefined();
		expect(env.envProblems).toEqual([
			'BETTER_AUTH_SECRET_FILE /nonexistent/secret cannot be read',
		]);
	});
	test('an empty file is a problem with its path', async () => {
		const path = file('\n');
		vi.stubEnv('BETTER_AUTH_SECRET_FILE', path);
		const env = await load();
		expect(env.secret('BETTER_AUTH_SECRET')).toBeUndefined();
		expect(env.envProblems).toEqual([
			`BETTER_AUTH_SECRET_FILE ${path} is empty`,
		]);
	});
	test('both X and X_FILE set: X_FILE wins with a warning', async () => {
		const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
		vi.stubEnv('BETTER_AUTH_SECRET', 'from-env');
		vi.stubEnv('BETTER_AUTH_SECRET_FILE', file('from-file\n'));
		expect((await load()).secret('BETTER_AUTH_SECRET')).toBe('from-file');
		expect(write.mock.calls.join()).toMatch(
			/BETTER_AUTH_SECRET.*BETTER_AUTH_SECRET_FILE/
		);
		expect(write.mock.calls.join()).not.toMatch(/from-/);
		write.mockRestore();
	});
});

describe('startupLine', () => {
	test('has version and modes, no secret', () => {
		vi.stubEnv('WIREVAULT_VERSION', '9.9.9');
		vi.stubEnv('BETTER_AUTH_SECRET', 'topsecret-topsecret-topsecret-1234');
		const line = startupLine({ smtpHost: 'smtp.example', trustProxy: '1' });
		expect(line).toBe(
			'WireVault 9.9.9 starting: REGISTRATION=invite HIBP_MODE=online SMTP=on TRUST_PROXY=1'
		);
		expect(line).not.toMatch(/topsecret/);
	});
	test('falls back to the package.json version', () => {
		vi.stubEnv('WIREVAULT_VERSION', '');
		const { version } = JSON.parse(
			readFileSync(new URL('../package.json', import.meta.url), 'utf8')
		) as { version: string };
		expect(startupLine({})).toContain(`WireVault ${version} starting:`);
	});
});

describe('file store settings', () => {
	const load = async (env: Record<string, string>) => {
		vi.resetModules();
		for (const name of [
			'STORAGE_DRIVER',
			'STORAGE_PATH',
			'S3_BUCKET',
			'S3_REGION',
			'S3_ACCESS_KEY_ID',
			'S3_SECRET_ACCESS_KEY',
			'S3_SECRET_ACCESS_KEY_FILE',
		]) {
			vi.stubEnv(name, env[name] ?? '');
		}
		const globals = await import('../src/globals');
		const { envProblems } = await import('../src/lib/env');
		return { globals, envProblems };
	};

	test('defaults: fs under /data/files', async () => {
		const { globals, envProblems } = await load({});
		expect(globals.STORAGE_DRIVER).toBe('fs');
		expect(globals.STORAGE_PATH).toBe('/data/files');
		expect(globals.S3_REGION).toBe('us-east-1');
		expect(envProblems).toEqual([]);
	});
	test('an unknown STORAGE_DRIVER is a problem', async () => {
		const { envProblems } = await load({ STORAGE_DRIVER: 'ftp' });
		expect(envProblems).toEqual([
			'STORAGE_DRIVER must be one of fs, s3, got "ftp"',
		]);
	});
	test('s3 needs a bucket and both keys or neither', async () => {
		let { envProblems } = await load({
			STORAGE_DRIVER: 's3',
			S3_ACCESS_KEY_ID: 'id',
		});
		expect(envProblems).toEqual([
			'S3_BUCKET is missing (STORAGE_DRIVER=s3)',
			'S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together',
		]);
		({ envProblems } = await load({
			STORAGE_DRIVER: 's3',
			S3_BUCKET: 'b',
		}));
		expect(envProblems).toEqual([]);
	});
	test('S3_SECRET_ACCESS_KEY_FILE is read like the other secrets', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'wv-s3-'));
		writeFileSync(join(dir, 'key'), 'from-file\n');
		const { globals, envProblems } = await load({
			STORAGE_DRIVER: 's3',
			S3_BUCKET: 'b',
			S3_ACCESS_KEY_ID: 'id',
			S3_SECRET_ACCESS_KEY_FILE: join(dir, 'key'),
		});
		expect(globals.S3_SECRET_ACCESS_KEY).toBe('from-file');
		expect(envProblems).toEqual([]);
	});
});
