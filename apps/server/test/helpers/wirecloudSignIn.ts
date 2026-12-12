import { expect } from 'vitest';
import prisma from '../../src/database';
import { call } from './app';
import { cookies } from './authFlow';
import type { FakeAccount, FakeWireCloud } from './fakeWireCloud';

/// Sign-in through the fake WireCloud, for the integration tests in
/// `wirecloud` mode.

let address = 0;
// better-auth limits sign-ins per address: one address per call.
export const nextAddress = () =>
	`10.81.${Math.floor(address / 250)}.${(address++ % 250) + 1}`;

export type SignedIn = { status: number; location: string; cookie: string };

/// The browser's way: start at WireVault, follow WireCloud's redirect by
/// hand, come back to the callback with the cookies of the start.
export async function signInThrough(
	fake: FakeWireCloud,
	account: FakeAccount
): Promise<SignedIn> {
	fake.setNext(account);
	const started = await call('POST', '/api/auth/sign-in/sso', {
		remoteAddress: nextAddress(),
		payload: {
			providerId: 'wirecloud',
			callbackURL: '/',
			errorCallbackURL: '/login',
		},
	});
	expect(started.statusCode).toBe(200);
	const jar = cookies(started);
	const authorized = await fetch(started.json<{ url: string }>().url, {
		redirect: 'manual',
	});
	expect(authorized.status).toBe(302);
	const back = new URL(authorized.headers.get('location')!);
	expect(back.origin).toBe('https://vault.example.com');
	const done = await call('GET', `${back.pathname}${back.search}`, {
		remoteAddress: nextAddress(),
		headers: { cookie: jar },
	});
	return {
		status: done.statusCode,
		location: String(done.headers.location),
		cookie: cookies(done, jar),
	};
}

/// The account's newest session has passed the possession proof.
export async function proven(userId: string) {
	const session = await prisma.session.findFirstOrThrow({
		where: { userId },
		orderBy: { createdAt: 'desc' },
	});
	await prisma.sessionKeyProof.create({
		data: { sessionId: session.id, verifiedAt: new Date() },
	});
	return session;
}
