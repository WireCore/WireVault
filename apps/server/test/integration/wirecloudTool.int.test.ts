import { afterEach, describe, expect, test, vi } from 'vitest';

// The mode is read once, when `globals.ts` is loaded. Each case loads the
// app anew (`vi.resetModules`) with its own environment, so one file covers
// both modes and every other file keeps the default `local`.
async function appIn(env: Record<string, string>) {
	vi.resetModules();
	for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
	return import('../helpers/app');
}

const WIRECLOUD = {
	AUTH_MODE: 'wirecloud',
	WIRECLOUD_URL: 'https://cloud.example/',
	WIRECLOUD_OIDC_CLIENT_ID: 'wirevault',
	WIRECLOUD_OIDC_CLIENT_SECRET: 'client-secret',
};

afterEach(() => vi.unstubAllEnvs());

describe('wirecloud mode', () => {
	test('describes the tool', async () => {
		const { call } = await appIn(WIRECLOUD);
		const response = await call('GET', '/.well-known/wirecloud-tool.json');
		expect(response.statusCode).toBe(200);
		expect(response.json()).toEqual({
			contract_version: 1,
			tool: 'wirevault',
			audience: 'https://vault.example.com',
			wirecloud_url: 'https://cloud.example',
			role_keys: ['owner', 'admin', 'member'],
			capabilities: { teams: true, events: true, limits: true },
			project_shares: 'tool',
			admin_api: '/wc/v1',
			events: [
				'membership.revoked',
				'membership.role_changed',
				'team.deleted',
				'account.suspended',
				'account.deleted',
				'org.deleted',
				'membership.snapshot',
				'team.member_added',
				'team.member_removed',
				'org.suspended',
				'org.resumed',
			],
		});
	});

	test('the instance names the mode and WireCloud, registration is closed', async () => {
		const { call } = await appIn(WIRECLOUD);
		const response = await call('GET', '/api/v1/instance');
		expect(response.json()).toEqual({
			authMode: 'wirecloud',
			wirecloudUrl: 'https://cloud.example',
			wirecloudAppUrl: 'https://cloud.example',
			registration: 'closed',
			mail: false,
			require2fa: false,
		});
	});
});

describe('local mode', () => {
	test('has no tool description', async () => {
		const { call } = await appIn({ AUTH_MODE: 'local' });
		const response = await call('GET', '/.well-known/wirecloud-tool.json');
		expect(response.statusCode).toBe(404);
	});

	test('route is 404 in local mode', async () => {
		const { call } = await appIn({ AUTH_MODE: 'local' });
		const response = await call('POST', '/wc/v1/events', {
			payload: { events: [] },
		});
		expect(response.statusCode).toBe(404);
	});

	test('the instance names the mode', async () => {
		const { call } = await appIn({});
		const body = (await call('GET', '/api/v1/instance')).json();
		expect(body.authMode).toBe('local');
		expect(body).not.toHaveProperty('wirecloudUrl');
	});
});
