import { beforeEach, expect, test } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { logout } from '../helpers/auth';

beforeEach(() => {
	logout();
});

test('GET /api/v1/instance reports setup, invite and the mail flag', async () => {
	prismaMock.user.count.mockResolvedValueOnce(0);
	let response = await call('GET', '/api/v1/instance');
	expect(response.statusCode).toBe(200);
	expect(response.json()).toEqual({
		authMode: 'local',
		registration: 'setup',
		mail: false,
		require2fa: false,
	});

	prismaMock.user.count.mockResolvedValueOnce(3);
	response = await call('GET', '/api/v1/instance');
	expect(response.json()).toEqual({
		authMode: 'local',
		registration: 'invite',
		mail: false,
		require2fa: false,
	});
});
