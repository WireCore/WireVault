import { describe, expect, it, vi } from 'vitest';
import {
	JwksCache,
	TokenError,
	createAdminVerifier,
} from '../../src/lib/wirecloud';
import {
	AUDIENCE,
	ISSUER,
	NOW,
	jwksOf,
	makeKey,
	signAdminToken,
} from '../helpers/wirecloud';
import type { TestKey } from '../helpers/wirecloud';

// Ported from WireTerm-Server's test/wirecloud/jwks.test.ts, with the admin
// verifier in place of the user token verifier (not part of WireVault yet).

const URL_ = 'http://wirecloud.test/.well-known/jwks.json';

/// A network you can control: the JWKS changes, calls are counted, and it
/// can go down.
function fakeNetwork(initial: TestKey[]) {
	const state = {
		keys: initial,
		calls: 0,
		fail: false,
		status: 200,
		body: undefined as string | undefined,
	};
	const fetchImpl = vi.fn(async () => {
		state.calls++;
		if (state.fail) throw new Error('network down');
		return new Response(
			state.body ?? JSON.stringify(jwksOf(...state.keys)),
			{ status: state.status }
		);
	}) as unknown as typeof fetch;
	return { state, fetchImpl };
}

function setup(keys: TestKey[], clock = { ms: NOW.getTime() }) {
	const network = fakeNetwork(keys);
	const cache = new JwksCache({
		url: URL_,
		fetchImpl: network.fetchImpl,
		now: () => clock.ms,
		ttlMs: 3_600_000,
		unknownKidRefreshMinIntervalMs: 30_000,
	});
	const verifier = createAdminVerifier({
		issuer: ISSUER,
		audience: AUDIENCE,
		keys: cache,
		now: () => new Date(clock.ms),
	});
	return { ...network, cache, verifier, clock };
}

/// A token issued at the clock's current time.
function signNow(key: TestKey, clock: { ms: number }, kid?: string) {
	const issued = Math.floor(clock.ms / 1000);
	return signAdminToken({
		key,
		kid,
		issuedAt: issued,
		expiresAt: issued + 300,
	});
}

async function kindOf(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		if (error instanceof TokenError) return error.kind;
		throw error;
	}
	return 'accepted';
}

describe('JwksCache', () => {
	it('loads the JWKS once and uses it for all further checks', async () => {
		const key = await makeKey('k1');
		const { verifier, state } = setup([key]);
		for (let i = 0; i < 5; i++) {
			await verifier.verify(await signAdminToken({ key }));
		}
		expect(state.calls).toBe(1);
	});

	it('refreshes once it is no longer fresh', async () => {
		const key = await makeKey('k1');
		const { verifier, state, clock } = setup([key]);
		await verifier.verify(await signAdminToken({ key }));
		clock.ms += 3_600_001;
		await verifier.verify(await signNow(key, clock));
		expect(state.calls).toBe(2);
	});

	it('keeps the old JWKS if WireCloud does not answer on refresh', async () => {
		const key = await makeKey('k1');
		const { verifier, state, clock } = setup([key]);
		await verifier.verify(await signAdminToken({ key }));

		state.fail = true;
		clock.ms += 3_600_001;
		expect(await kindOf(verifier.verify(await signNow(key, clock)))).toBe(
			'accepted'
		);
	});

	it('reports jwks_unavailable if there never was a JWKS', async () => {
		const key = await makeKey('k1');
		const { verifier, state } = setup([key]);
		state.fail = true;
		expect(
			await kindOf(verifier.verify(await signAdminToken({ key })))
		).toBe('jwks_unavailable');
	});

	it.each([
		['error status', { status: 500 }],
		['no JSON', { body: 'not json' }],
		['without keys', { body: '{"foo":1}' }],
		['keys not an array', { body: '{"keys":"x"}' }],
		['too large', { body: 'x'.repeat(70_000) }],
	])('rejects an unusable response: %s', async (_name, change) => {
		const key = await makeKey('k1');
		const { verifier, state } = setup([key]);
		Object.assign(state, change);
		expect(
			await kindOf(verifier.verify(await signAdminToken({ key })))
		).toBe('jwks_unavailable');
	});

	it('does not reload right after loading, not even for an unknown kid', async () => {
		const first = await makeKey('k1');
		const next = await makeKey('k2');
		const { verifier, state } = setup([first]);
		await verifier.verify(await signAdminToken({ key: first }));
		expect(state.calls).toBe(1);

		// WireCloud has published a new key in advance, but the minimum
		// interval since the last load has not passed yet: the tool does not
		// ask again and rejects the unknown kid.
		state.keys = [first, next];
		const token = await signAdminToken({ key: next });
		expect(await kindOf(verifier.verify(token))).toBe('unknown_key');
		expect(state.calls).toBe(1);
	});

	it('reloads for an unknown kid once the minimum interval has passed', async () => {
		const first = await makeKey('k1');
		const next = await makeKey('k2');
		const { verifier, state, clock } = setup([first]);
		await verifier.verify(await signAdminToken({ key: first }));

		state.keys = [first, next];
		clock.ms += 31_000;
		expect(await kindOf(verifier.verify(await signNow(next, clock)))).toBe(
			'accepted'
		);
		expect(state.calls).toBe(2);
	});

	it('reloads for made-up kids at most once per minimum interval', async () => {
		const key = await makeKey('k1');
		const { verifier, state, clock } = setup([key]);
		await verifier.verify(await signAdminToken({ key }));
		expect(state.calls).toBe(1);

		clock.ms += 31_000;
		for (let i = 0; i < 20; i++) {
			await kindOf(
				verifier.verify(await signNow(key, clock, `made-up-${i}`))
			);
		}
		// One reload for the first, all others are throttled.
		expect(state.calls).toBe(2);

		clock.ms += 31_000;
		await kindOf(verifier.verify(await signNow(key, clock, 'one-more')));
		expect(state.calls).toBe(3);
	});

	it('merges concurrent load attempts into one', async () => {
		const key = await makeKey('k1');
		const { verifier, state } = setup([key]);
		const token = await signAdminToken({ key });
		await Promise.all(
			Array.from({ length: 10 }, () => verifier.verify(token))
		);
		expect(state.calls).toBe(1);
	});

	it('holds on to a superseded key as long as it is in the JWKS', async () => {
		const first = await makeKey('k1');
		const next = await makeKey('k2');
		const { verifier, state, clock } = setup([first, next]);
		await verifier.verify(await signAdminToken({ key: first }));

		// The old key stays in the JWKS (phase-out), an old token remains valid.
		clock.ms += 31_000;
		state.keys = [first, next];
		expect(await kindOf(verifier.verify(await signNow(first, clock)))).toBe(
			'accepted'
		);
	});
});
