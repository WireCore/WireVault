import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import {
	chargeStorage,
	getStorageLimits,
	getStorageUsage,
	releaseStorage,
	setStorageLimits,
	type StorageOwner,
} from '../../src/services/StorageService';

const MiB = 1024 * 1024;
const alice: StorageOwner = { type: 'user', id: 'u-alice' };
const org: StorageOwner = { type: 'org', id: 'u-alice' };

beforeEach(async () => {
	await prisma.storageUsage.deleteMany();
	await prisma.instanceSetting.deleteMany({
		where: { key: { contains: '-bytes' } },
	});
});

test('limits: defaults, stored values, a broken value falls back', async () => {
	expect(await getStorageLimits()).toEqual({
		sendMaxFileBytes: 25 * MiB,
		sendQuotaPerAccountBytes: 500 * MiB,
		attachmentMaxFileBytes: 25 * MiB,
		attachmentQuotaPerOwnerBytes: 1024 * MiB,
	});
	const limits = {
		sendMaxFileBytes: 100 * MiB,
		sendQuotaPerAccountBytes: 1024 * MiB,
		attachmentMaxFileBytes: MiB,
		attachmentQuotaPerOwnerBytes: 50 * 1024 * MiB,
	};
	await setStorageLimits(limits);
	expect(await getStorageLimits()).toEqual(limits);
	await prisma.instanceSetting.update({
		where: { key: 'send-max-file-bytes' },
		data: { value: 'nonsense' },
	});
	expect((await getStorageLimits()).sendMaxFileBytes).toBe(25 * MiB);
});

test('charge counts per kind and owner and refuses past the quota with 409 SN-QUOTA', async () => {
	await prisma.$transaction((tx) =>
		chargeStorage(tx, 'send', alice, 60, 100)
	);
	await prisma.$transaction((tx) =>
		chargeStorage(tx, 'send', alice, 40, 100)
	);
	await expect(
		prisma.$transaction((tx) => chargeStorage(tx, 'send', alice, 1, 100))
	).rejects.toMatchObject({ status: 409, code: 'SN-QUOTA' });
	// Other kinds and owners have their own count.
	await prisma.$transaction((tx) =>
		chargeStorage(tx, 'attachment', alice, 100, 100)
	);
	await prisma.$transaction((tx) =>
		chargeStorage(tx, 'attachment', org, 100, 100)
	);
	expect(await getStorageUsage('send', alice)).toBe(100);
	expect(await getStorageUsage('attachment', org)).toBe(100);
	expect(await getStorageUsage('send', { type: 'user', id: 'nobody' })).toBe(
		0
	);
	// A single file over the quota is refused even for a new owner.
	await expect(
		prisma.$transaction((tx) =>
			chargeStorage(tx, 'send', { type: 'user', id: 'bob' }, 101, 100)
		)
	).rejects.toMatchObject({ code: 'SN-QUOTA' });
});

test('a refused charge rolls back with its transaction', async () => {
	await expect(
		prisma.$transaction(async (tx) => {
			await chargeStorage(tx, 'send', alice, 50, 100);
			throw new Error('record not created');
		})
	).rejects.toThrow('record not created');
	expect(await getStorageUsage('send', alice)).toBe(0);
});

test('release takes bytes off, never below zero', async () => {
	await prisma.$transaction((tx) =>
		chargeStorage(tx, 'send', alice, 70, 100)
	);
	await prisma.$transaction((tx) => releaseStorage(tx, 'send', alice, 30));
	expect(await getStorageUsage('send', alice)).toBe(40);
	await prisma.$transaction((tx) => releaseStorage(tx, 'send', alice, 99));
	expect(await getStorageUsage('send', alice)).toBe(0);
});

test('concurrent charges never pass the quota together', async () => {
	const results = await Promise.allSettled(
		Array.from({ length: 10 }, () =>
			prisma.$transaction((tx) =>
				chargeStorage(tx, 'send', alice, 30, 100)
			)
		)
	);
	const ok = results.filter((r) => r.status === 'fulfilled').length;
	expect(ok).toBe(3);
	for (const r of results) {
		if (r.status === 'rejected')
			expect(r.reason).toMatchObject({ code: 'SN-QUOTA' });
	}
	expect(await getStorageUsage('send', alice)).toBe(90);
});
