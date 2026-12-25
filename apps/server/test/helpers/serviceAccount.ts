import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { call } from './app';
import { SEALED, WRAP, type Who, api, pub } from './org';

/// Automation service accounts (phase 5) through their routes.

/// Created by `by` (owner or admin, fresh session): account key `pub(7)`,
/// membership key `pub(8)`, wrapped to org key 1.
export async function createServiceAccount(
	by: Who,
	orgId: string,
	name = 'CI'
) {
	const response = await api(
		'POST',
		`/api/v1/orgs/${orgId}/service-accounts`,
		by,
		{
			name,
			publicKey: pub(7),
			membership: { publicKey: pub(8), privateWrap: WRAP },
			orgWrap: { orgKeyId: 1, envelope: WRAP },
		}
	);
	expect(response.statusCode).toBe(201);
	return response.json<{ id: string; memberId: string }>();
}

/// A token as the client makes it: the server gets `SHA-256(authKey)` and
/// the sealed key, the sign-in `authKey` (base64url). Expires in `ms`.
export function newToken(ms = 30 * 24 * 60 * 60 * 1000) {
	const id = randomUUID();
	const authKey = randomBytes(32).toString('base64url');
	const authKeyHash = createHash('sha256')
		.update(Buffer.from(authKey, 'base64url'))
		.digest('base64');
	return {
		id,
		authKey,
		body: {
			tokenId: id,
			authKeyHash,
			wrappedKey: SEALED,
			expiresAt: new Date(Date.now() + ms).toISOString(),
		},
		signIn: { tokenId: id, authKey },
	};
}

export const createToken = (
	by: Who,
	orgId: string,
	accountId: string,
	body: Record<string, unknown>
) =>
	api(
		'POST',
		`/api/v1/orgs/${orgId}/service-accounts/${accountId}/tokens`,
		by,
		body
	);

let address = 0;
// Every sign-in counts against the address (120 per minute): a new one
// each call unless given.
export const tokenSession = (
	payload: { tokenId: string; authKey: string },
	remoteAddress = `10.81.${Math.floor(address / 250)}.${(address++ % 250) + 1}`
) => call('POST', '/api/v1/service/token-session', { remoteAddress, payload });

/// A request with the service session in the `Authorization` header.
export const serviceCall = (
	session: string,
	method: 'GET' | 'POST' | 'PUT' | 'DELETE',
	url: string,
	payload?: unknown
) =>
	call(method, url, {
		payload,
		headers: { authorization: `Bearer ${session}` },
	});
