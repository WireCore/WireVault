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
import {
	applyEvents,
	type WireCloudEvent,
} from 'services/WireCloudEventService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

// Bounds as in WireTerm's route; the snapshot rows are checked by the
// service, so that a bad one is rejected, not answered with 400 (WireCloud
// would deliver it forever).
const wcId = { type: 'string', maxLength: 191 };
const MAX_SNAPSHOT = 200_000;
const eventsBody = {
	type: 'object',
	required: ['events'],
	properties: {
		events: {
			type: 'array',
			minItems: 1,
			maxItems: 100,
			items: {
				type: 'object',
				required: ['id', 'type', 'sequence'],
				properties: {
					id: { type: 'string', minLength: 1, maxLength: 191 },
					type: { type: 'string', maxLength: 48 },
					sequence: { type: 'integer', minimum: 0 },
					at: { type: 'string', maxLength: 64 },
					company: wcId,
					account: wcId,
					team: wcId,
					team_name: { type: 'string', maxLength: 255 },
					role: { type: 'string', maxLength: 32 },
					memberships: { type: 'array', maxItems: MAX_SNAPSHOT },
					companies: { type: 'array', maxItems: MAX_SNAPSHOT },
					private_accounts: { type: 'array', maxItems: MAX_SNAPSHOT },
				},
			},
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

	// Events and the daily snapshot (VERTRAG.md 7), at least once and in
	// order. The token is checked before the body is read.
	fastify.post<{ Body: { events: WireCloudEvent[] } }>(
		'/wc/v1/events',
		{
			schema: { hide: true, body: eventsBody },
			bodyLimit: 16 * 1024 * 1024,
			onRequest: admin('events:write'),
		},
		async (request) => applyEvents(request.body.events, WIRECLOUD_ISSUER!)
	);
};
