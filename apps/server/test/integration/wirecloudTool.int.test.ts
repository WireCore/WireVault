import { expect, test, vi } from 'vitest';

// WireCloud mode for this whole file, set before the app is loaded, since
// `globals.ts` reads the settings once. `local` mode has a file of its own
// (`wirecloudLocal.int.test.ts`).
vi.hoisted(() => {
	process.env.AUTH_MODE = 'wirecloud';
	process.env.WIRECLOUD_URL = 'https://cloud.example/';
	process.env.WIRECLOUD_OIDC_CLIENT_ID = 'wirevault';
	process.env.WIRECLOUD_OIDC_CLIENT_SECRET = 'client-secret';
});

import { call } from '../helpers/app';

test('describes the tool', async () => {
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
	const response = await call('GET', '/api/v1/instance');
	expect(response.json()).toEqual({
		authMode: 'wirecloud',
		wirecloudUrl: 'https://cloud.example',
		wirecloudAppUrl: 'https://cloud.example',
		registration: 'closed',
		mail: false,
		require2fa: false,
		attachmentMaxFileBytes: 25 * 1024 * 1024,
		sendMaxFileBytes: 25 * 1024 * 1024,
		publicUrl: 'https://vault.example.com',
		version: expect.stringMatching(/^\d+\.\d+\.\d+/),
		minMobileVersion: '0.1.0',
	});
});
