import { beforeAll, beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { call } from '../helpers/app';
import {
	account,
	auth,
	createOrg,
	pub,
	resetDatabase,
	setKeys,
	type Who,
} from '../helpers/org';

let counter = 0;
const lookup = (id: string, ip = `10.20.0.${++counter}`) =>
	call('GET', `/api/v1/org-invitations/${id}`, { remoteAddress: ip });

let owner: Who;
beforeAll(async () => {
	await resetDatabase();
});
beforeEach(async () => {
	await resetDatabase();
	owner = await account('owner');
});

async function invite(orgId: string, email = 'bob@example.com') {
	const response = await auth('organization/invite-member', owner, {
		email,
		role: 'admin',
		organizationId: orgId,
	});
	expect(response.statusCode).toBe(200);
	return response.json<{ id: string }>().id;
}

test('a pending invitation is public and shows exactly org name, role, email, expiry and org key', async () => {
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const id = await invite(orgId);
	const response = await lookup(id);
	expect(response.statusCode).toBe(200);
	const body = response.json<Record<string, unknown>>();
	expect(Object.keys(body).sort()).toEqual([
		'email',
		'expiresAt',
		'orgKey',
		'orgName',
		'role',
	]);
	expect(body).toMatchObject({
		orgName: 'Acme',
		role: 'admin',
		email: 'bob@example.com',
		orgKey: { keyId: 1, publicKey: pub(9) },
	});
});

test('a keyless organisation gives orgKey null', async () => {
	const orgId = await createOrg(owner);
	const response = await lookup(await invite(orgId));
	expect(response.statusCode).toBe(200);
	expect(response.json<{ orgKey: unknown }>().orgKey).toBeNull();
});

test.each(['accepted', 'rejected', 'canceled', 'expired', 'unknown'])(
	'%s gives 404 I-IV',
	async (state) => {
		const orgId = await createOrg(owner);
		let id = await invite(orgId);
		if (state === 'expired')
			await prisma.invitation.update({
				where: { id },
				data: { expiresAt: new Date(Date.now() - 1000) },
			});
		else if (state === 'unknown') id = 'nope';
		else
			await prisma.invitation.update({
				where: { id },
				data: { status: state },
			});
		const response = await lookup(id);
		expect([response.statusCode, response.json().code]).toEqual([
			404,
			'I-IV',
		]);
	}
);

test('the lookup is limited to 30 per minute and address', async () => {
	const codes = [];
	for (let i = 0; i < 31; i++)
		codes.push((await lookup('nope', '10.21.0.1')).statusCode);
	expect(codes).toEqual([...Array<number>(30).fill(404), 429]);
});
