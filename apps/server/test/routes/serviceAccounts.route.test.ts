import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';

const signIn = (remoteAddress: string) =>
	call('POST', '/api/v1/service/token-session', {
		remoteAddress,
		payload: {
			tokenId: randomUUID(),
			authKey: randomBytes(32).toString('base64url'),
		},
	});

test('every token sign-in counts against the address, IPv6 by its /64, before the token is looked up', async () => {
	prismaMock.serviceToken.findUnique.mockResolvedValue(null);
	for (let i = 0; i < 120; i++) {
		const address = `2001:db8:1:2::${(i % 2 ? 1 : 0xffff).toString(16)}`;
		expect((await signIn(address)).statusCode).toBe(401);
	}
	expect(prismaMock.serviceToken.findUnique).toHaveBeenCalledTimes(120);

	// Another address of the same /64: limited without a lookup.
	const limited = await signIn('2001:db8:1:2:abcd::5');
	expect(limited.statusCode).toBe(429);
	expect(limited.json()).toMatchObject({
		code: 'RL',
		detail: expect.stringMatching(/^Too many sign-ins from this address/),
	});
	expect(prismaMock.serviceToken.findUnique).toHaveBeenCalledTimes(120);

	expect((await signIn('2001:db8:1:3::1')).statusCode).toBe(401);
});
