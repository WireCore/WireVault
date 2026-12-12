import { FastifyInstance, FastifyRequest } from 'fastify';
import {
	WIRECLOUD_AUDIENCE,
	WIRECLOUD_ISSUER,
	WIRECLOUD_JWKS_URL,
	WIRECLOUD_URL,
} from 'globals';
import {
	CONTRACT_VERSION,
	EVENT_TYPES,
	JwksCache,
	ROLE_KEYS,
	TokenError,
	createAdminVerifier,
} from 'lib/wirecloud';
import { session } from 'services/AuthService';
import { endSession } from 'services/WireCloudAuthService';
import { applyEvents } from 'services/WireCloudEventService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

// Only the envelope: every field of an event, the size of the snapshot
// arrays included, is checked by the service, so that a bad one is counted
// `rejected` instead of failing the whole batch with 400, which WireCloud
// would deliver forever.
const eventsBody = {
	type: 'object',
	required: ['events'],
	properties: {
		events: {
			type: 'array',
			minItems: 1,
			maxItems: 100,
			items: { type: 'object' },
		},
	},
};

/// Only registered in `wirecloud` mode (see config/routes.ts).
export default (fastify: FastifyInstance) => {
	const verifier = createAdminVerifier({
		issuer: WIRECLOUD_ISSUER!,
		audience: WIRECLOUD_AUDIENCE!,
		keys: new JwksCache({ url: WIRECLOUD_JWKS_URL! }),
	});

	/// WireCloud's admin token (`typ: wc-admin`) with `scope`: 401 without a
	/// valid one, 403 without the scope.
	const admin = (scope: string) => async (request: FastifyRequest) => {
		const token = /^Bearer (\S+)$/.exec(
			request.headers.authorization ?? ''
		)?.[1];
		let claims;
		try {
			claims = token ? await verifier.verify(token) : undefined;
		} catch (error) {
			if (!(error instanceof TokenError)) throw error;
		}
		if (!claims) {
			throw new HttpError(401, ErrorCodes.AUTH_NOT_AUTHENTICATED);
		}
		if (!claims.scopes.includes(scope)) {
			throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
		}
	};

	// The tool describes itself to WireCloud (VERTRAG.md 7).
	fastify.get(
		'/.well-known/wirecloud-tool.json',
		{ schema: { hide: true } },
		async () => ({
			contract_version: CONTRACT_VERSION,
			tool: 'wirevault',
			audience: WIRECLOUD_AUDIENCE,
			wirecloud_url: WIRECLOUD_URL,
			role_keys: ROLE_KEYS,
			capabilities: { teams: true, events: true, limits: true },
			project_shares: 'tool',
			admin_api: '/wc/v1',
			events: EVENT_TYPES,
		})
	);

	// Signing out of the web app ends the WireCloud session too: the client
	// asks for the endpoint and the form fields before it ends its own
	// session. WireCloud being unreachable keeps the sign-out local.
	fastify.get('/api/v1/wirecloud/end-session', async (request) => {
		const { user } = await session(request);
		const end = await endSession(user.id).catch((error: unknown) => {
			request.log.warn(error, 'WireCloud end_session_endpoint unknown');
			return null;
		});
		return end ?? { endpoint: null };
	});

	// Events and the daily snapshot (VERTRAG.md 7), at least once and in
	// order. The token is checked before the body is read.
	fastify.post<{ Body: { events: Record<string, unknown>[] } }>(
		'/wc/v1/events',
		{
			schema: { hide: true, body: eventsBody },
			// 200 000 snapshot rows with UUIDs are about 19 MB.
			bodyLimit: 32 * 1024 * 1024,
			onRequest: admin('events:write'),
		},
		async (request) => applyEvents(request.body.events, WIRECLOUD_ISSUER!)
	);
};
