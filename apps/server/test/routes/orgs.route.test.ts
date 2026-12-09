import { beforeEach, expect, test } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { loginAs, logout } from '../helpers/auth';

const WRAP = 'wv1.x25519-xc20p.AAAA.BBBB.CCCC';
const keys = (overrides: Record<string, unknown> = {}) => ({
	keyId: 1,
	publicKey: Buffer.alloc(32, 9).toString('base64'),
	grant: { envelope: WRAP },
	...overrides,
});

beforeEach(() => {
	loginAs('user-1');
	prismaMock.sessionKeyProof.findUnique.mockResolvedValue({
		sessionId: 'session-1',
	});
	prismaMock.member.findUnique.mockResolvedValue({
		id: 'm1',
		organizationId: 'org-1',
		userId: 'user-1',
		role: 'owner',
	});
});

test('without a session every org route is 401 A-NA', async () => {
	logout();
	for (const [method, url] of [
		['GET', '/api/v1/orgs/org-1/members'],
		['GET', '/api/v1/key-requests'],
	] as const) {
		const response = await call(method, url);
		expect([response.statusCode, response.json().code]).toEqual([
			401,
			'A-NA',
		]);
	}
});

test('without the possession proof: 403 K-PR', async () => {
	prismaMock.sessionKeyProof.findUnique.mockResolvedValue(null);
	const response = await call('GET', '/api/v1/orgs/org-1/members');
	expect([response.statusCode, response.json().code]).toEqual([403, 'K-PR']);
});

test('a non-member gets 404 O-NF, a plain member 403 A-NATR', async () => {
	prismaMock.member.findUnique.mockResolvedValueOnce(null);
	const stranger = await call('PUT', '/api/v1/orgs/org-1/keys', {
		payload: keys(),
	});
	expect([stranger.statusCode, stranger.json().code]).toEqual([404, 'O-NF']);
	prismaMock.member.findUnique.mockResolvedValueOnce({
		id: 'm1',
		role: 'member',
	});
	const plain = await call('GET', '/api/v1/orgs/org-1/invitations');
	expect([plain.statusCode, plain.json().code]).toEqual([403, 'A-NATR']);
});

test('PUT keys refuses another keyId, a bad public key or envelope with 400 V-IP', async () => {
	for (const body of [
		keys({ keyId: 2 }),
		keys({ publicKey: Buffer.alloc(31).toString('base64') }),
		keys({ grant: { envelope: 'wv1.xc20p.AAAA.BBBB' } }),
		keys({ membership: { publicKey: keys().publicKey } }),
	]) {
		const response = await call('PUT', '/api/v1/orgs/org-1/keys', {
			payload: body,
		});
		expect([response.statusCode, response.json().code]).toEqual([
			400,
			'V-IP',
		]);
	}
	expect(prismaMock.$transaction).not.toHaveBeenCalled();
});

test('audit limit is 1..100 and a policy needs a boolean', async () => {
	for (const limit of ['0', '101', 'x']) {
		const response = await call('GET', '/api/v1/orgs/org-1/audit', {
			query: { limit },
		});
		expect(response.statusCode).toBe(400);
	}
	const policy = await call('PATCH', '/api/v1/orgs/org-1/policy', {
		payload: { adminsSeeAllVaults: 'yes' },
	});
	expect([policy.statusCode, policy.json().code]).toEqual([400, 'V-IP']);
});
