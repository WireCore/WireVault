import { expect, test, vi } from 'vitest';
import prismaMock from '../helpers/prisma';

// globals.ts reads REGISTRATION once on import.
vi.stubEnv('REGISTRATION', 'open');
const { decideRole, describe } =
	await import('../../src/services/InstanceService');

test('REGISTRATION=open lets a second account in as user', async () => {
	prismaMock.user.count.mockResolvedValue(1);
	expect(await decideRole('b@x', undefined, prismaMock as never)).toBe(
		'user'
	);
	expect(prismaMock.instanceInvite.findUnique).not.toHaveBeenCalled();
});

test('the first account is still admin when open', async () => {
	prismaMock.user.count.mockResolvedValue(0);
	expect(await decideRole('a@x', undefined, prismaMock as never)).toBe(
		'admin'
	);
});

test('instance reports open', async () => {
	prismaMock.user.count.mockResolvedValue(1);
	prismaMock.instanceSetting.findMany.mockResolvedValue([]);
	expect((await describe()).registration).toBe('open');
});
