import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import prismaMock from '../helpers/prisma';
import { create } from '../../src/services/InviteService';

test('invite link contains only the token, the DB only its sha256', async () => {
	prismaMock.instanceInvite.create.mockResolvedValue({ id: 'inv-1' });
	const result = await create('admin-1', 'Bob@Example.com');

	const token = new URL(result.link).searchParams.get('invite') as string;
	expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes, base64url
	expect(new URL(result.link).pathname).toBe('/register');

	const data = (
		prismaMock.instanceInvite.create.mock.calls[0][0] as {
			data: {
				tokenHash: string;
				email: string;
				createdById: string;
				expiresAt: Date;
			};
		}
	).data;
	expect(data.tokenHash).toBe(
		createHash('sha256').update(token).digest('hex')
	);
	expect(JSON.stringify(data)).not.toContain(token);
	expect(data.email).toBe('bob@example.com');
	expect(data.createdById).toBe('admin-1');
	// 168 hours by default
	const hours = (data.expiresAt.getTime() - Date.now()) / 3_600_000;
	expect(hours).toBeGreaterThan(167.9);
	expect(hours).toBeLessThanOrEqual(168);
	expect(result).toMatchObject({ id: 'inv-1', mailed: false });
});
