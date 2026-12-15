import { beforeEach, expect, test } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { logout } from '../helpers/auth';

beforeEach(() => {
	logout();
});

test('GET /api/v1/instance reports setup, invite, the mail flag and the attachment limit', async () => {
	prismaMock.instanceSetting.findMany.mockResolvedValue([]);
	prismaMock.user.count.mockResolvedValueOnce(0);
	let response = await call('GET', '/api/v1/instance');
	expect(response.statusCode).toBe(200);
	expect(response.json()).toEqual({
		authMode: 'local',
		registration: 'setup',
		mail: false,
		require2fa: false,
		attachmentMaxFileBytes: 25 * 1024 * 1024,
		sendMaxFileBytes: 25 * 1024 * 1024,
	});

	prismaMock.user.count.mockResolvedValueOnce(3);
	response = await call('GET', '/api/v1/instance');
	expect(response.json()).toEqual({
		authMode: 'local',
		registration: 'invite',
		mail: false,
		require2fa: false,
		attachmentMaxFileBytes: 25 * 1024 * 1024,
		sendMaxFileBytes: 25 * 1024 * 1024,
	});
});

test('the attachment limit is the one the admin set', async () => {
	prismaMock.instanceSetting.findMany.mockResolvedValue([
		{ key: 'attachment-max-file-bytes', value: String(50 * 1024 * 1024) },
	]);
	prismaMock.user.count.mockResolvedValueOnce(3);
	const response = await call('GET', '/api/v1/instance');
	expect(response.json().attachmentMaxFileBytes).toBe(50 * 1024 * 1024);
});
