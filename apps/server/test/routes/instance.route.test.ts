import { beforeEach, expect, test, vi } from 'vitest';
import {
	forgetCachedStorageLimits,
	setStorageLimits,
} from '../../src/services/StorageService';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { logout } from '../helpers/auth';

beforeEach(() => {
	forgetCachedStorageLimits();
	logout();
});

test('GET /api/v1/instance reports setup, invite, the mail flag, the attachment limit and the versions', async () => {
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
		publicUrl: 'https://vault.example.com',
		version: expect.stringMatching(/^\d+\.\d+\.\d+/),
		minMobileVersion: '0.1.0',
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
		publicUrl: 'https://vault.example.com',
		version: expect.stringMatching(/^\d+\.\d+\.\d+/),
		minMobileVersion: '0.1.0',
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

test('the limits are read once a minute, and at once after the admin sets them', async () => {
	vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') });
	try {
		prismaMock.instanceSetting.findMany.mockResolvedValue([]);
		prismaMock.user.count.mockResolvedValue(3);
		await call('GET', '/api/v1/instance');
		await call('GET', '/api/v1/instance');
		expect(prismaMock.instanceSetting.findMany).toHaveBeenCalledTimes(1);

		// A change by another process shows after the minute.
		prismaMock.instanceSetting.findMany.mockResolvedValue([
			{ key: 'send-max-file-bytes', value: String(40 * 1024 * 1024) },
		]);
		expect((await call('GET', '/api/v1/instance')).json()).toMatchObject({
			sendMaxFileBytes: 25 * 1024 * 1024,
		});
		vi.advanceTimersByTime(61_000);
		expect((await call('GET', '/api/v1/instance')).json()).toMatchObject({
			sendMaxFileBytes: 40 * 1024 * 1024,
		});
		expect(prismaMock.instanceSetting.findMany).toHaveBeenCalledTimes(2);

		// The admin's own change shows at once in this process.
		await call('GET', '/api/v1/instance');
		prismaMock.$transaction.mockResolvedValue([]);
		await setStorageLimits({
			sendMaxFileBytes: 50 * 1024 * 1024,
			sendQuotaPerAccountBytes: 100 * 1024 * 1024,
			attachmentMaxFileBytes: 25 * 1024 * 1024,
			attachmentQuotaPerOwnerBytes: 100 * 1024 * 1024,
		});
		prismaMock.instanceSetting.findMany.mockResolvedValue([
			{ key: 'send-max-file-bytes', value: String(50 * 1024 * 1024) },
		]);
		expect((await call('GET', '/api/v1/instance')).json()).toMatchObject({
			sendMaxFileBytes: 50 * 1024 * 1024,
		});
	} finally {
		vi.useRealTimers();
	}
});
