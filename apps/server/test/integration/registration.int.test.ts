import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { lockRegistration } from '../../src/services/InstanceService';
import { create } from '../../src/services/InviteService';
import { call } from '../helpers/app';

let counter = 0;
// better-auth limits sign-ups per address, so every request gets its own.
function signUp(email: string, inviteToken?: string) {
	counter += 1;
	return call('POST', '/api/auth/sign-up/email', {
		remoteAddress: `10.0.${Math.floor(counter / 250)}.${(counter % 250) + 1}`,
		payload: { name: email, email, password: 'correct horse', inviteToken },
	});
}

const tokenOf = (link: string) =>
	new URL(link).searchParams.get('invite') as string;

beforeEach(async () => {
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
	await prisma.instanceInvite.deleteMany();
});

test('concurrent first sign-ups produce exactly one admin', async () => {
	const responses = await Promise.all(
		['a', 'b', 'c', 'd'].map((name) => signUp(`${name}@example.com`))
	);

	const codes = responses.map((response) => response.statusCode).sort();
	expect(codes).toEqual([200, 403, 403, 403]);
	for (const refused of responses.filter((r) => r.statusCode === 403)) {
		expect(refused.json().code).toBe('I-RQ');
	}
	const users = await prisma.user.findMany();
	expect(users).toHaveLength(1);
	expect(users[0].instanceRole).toBe('admin');
});

test('one invite redeemed concurrently makes exactly one account', async () => {
	expect((await signUp('admin@example.com')).statusCode).toBe(200);
	const admin = await prisma.user.findFirstOrThrow();
	const invite = await create(admin.id);

	const responses = await Promise.all(
		['a', 'b', 'c', 'd'].map((name) =>
			signUp(`${name}@example.com`, tokenOf(invite.link))
		)
	);

	expect(responses.map((r) => r.statusCode).sort()).toEqual([
		200, 403, 403, 403,
	]);
	for (const refused of responses.filter((r) => r.statusCode === 403)) {
		expect(refused.json().code).toBe('I-IV');
	}
	expect(await prisma.user.count()).toBe(2);
	const stored = await prisma.instanceInvite.findUniqueOrThrow({
		where: { id: invite.id },
	});
	const winner = await prisma.user.findFirstOrThrow({
		where: { instanceRole: 'user' },
	});
	expect(stored.usedAt).not.toBeNull();
	expect(stored.usedById).toBe(winner.id);
});

test('expired, used and unknown invites are refused, wrong email too', async () => {
	await signUp('admin@example.com');
	const admin = await prisma.user.findFirstOrThrow();
	const expired = await create(admin.id);
	await prisma.instanceInvite.update({
		where: { id: expired.id },
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	const bound = await create(admin.id, 'bob@example.com');

	let response = await signUp('x@example.com', tokenOf(expired.link));
	expect([response.statusCode, response.json().code]).toEqual([403, 'I-IV']);
	response = await signUp('x@example.com', 'not-a-token');
	expect(response.json().code).toBe('I-IV');
	response = await signUp('eve@example.com', tokenOf(bound.link));
	expect([response.statusCode, response.json().code]).toEqual([403, 'I-EM']);
	expect(await prisma.user.count()).toBe(1);

	// The refusal did not burn the invitation: the right address still works.
	response = await signUp('Bob@Example.com', tokenOf(bound.link));
	expect(response.statusCode).toBe(200);
	response = await signUp('late@example.com', tokenOf(bound.link));
	expect(response.json().code).toBe('I-IV');
});

test('a sign-up that fails after the invite check does not burn the invite', async () => {
	await signUp('admin@example.com');
	const admin = await prisma.user.findFirstOrThrow();
	const invite = await create(admin.id);

	// The address exists already: better-auth refuses.
	const response = await signUp('admin@example.com', tokenOf(invite.link));
	expect(response.statusCode).toBeGreaterThanOrEqual(400);
	const stored = await prisma.instanceInvite.findUniqueOrThrow({
		where: { id: invite.id },
	});
	expect(stored.usedAt).toBeNull();
});

// Holds the registration lock until `release` is called.
async function holdLock() {
	let release!: () => void;
	const released = new Promise<void>((resolve) => (release = resolve));
	let locked!: () => void;
	const hasLock = new Promise<void>((resolve) => (locked = resolve));
	const holder = prisma.$transaction(
		async (tx) => {
			await lockRegistration(tx);
			locked();
			await released;
		},
		{ timeout: 60_000 }
	);
	await hasLock;
	return async () => {
		release();
		await holder;
	};
}

test('an uninvited attempt never touches the lock', async () => {
	await signUp('admin@example.com');
	const release = await holdLock();
	try {
		const started = Date.now();
		const response = await signUp('x@example.com');
		expect([response.statusCode, response.json().code]).toEqual([
			403,
			'I-RQ',
		]);
		expect(Date.now() - started).toBeLessThan(1000);
	} finally {
		await release();
	}
});

test('a valid invite that cannot get the lock in time gets 503 R-BUSY', async () => {
	await signUp('admin@example.com');
	const admin = await prisma.user.findFirstOrThrow();
	const invite = await create(admin.id);
	const release = await holdLock();
	try {
		const response = await signUp('x@example.com', tokenOf(invite.link));
		expect([response.statusCode, response.json().code]).toEqual([
			503,
			'R-BUSY',
		]);
	} finally {
		await release();
	}
	// Nothing was burnt: after the lock is free the invite works.
	expect(
		(await signUp('x@example.com', tokenOf(invite.link))).statusCode
	).toBe(200);
});
