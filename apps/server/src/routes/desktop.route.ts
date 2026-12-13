import { FastifyInstance } from 'fastify';
import { requireFreshUser } from 'services/AuthService';
import {
	createDesktopCode,
	exchangeDesktopCode,
} from 'services/DesktopSessionService';

/// 32 bytes, base64url without padding: the code and the PKCE challenge.
const base64url32 = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' };

/// Connecting the desktop app (phase 4): the web app's page
/// `/connect-desktop` asks for a one-time code bound to the app's PKCE
/// challenge and hands it to the app's loopback listener; the app exchanges
/// it with its verifier for its own session.
export default (fastify: FastifyInstance) => {
	fastify.post<{ Body: { challenge: string } }>(
		'/api/v1/desktop/codes',
		{
			schema: {
				body: {
					type: 'object',
					required: ['challenge'],
					additionalProperties: false,
					properties: { challenge: base64url32 },
				},
			},
		},
		async (request, reply) =>
			reply
				.status(201)
				.send(
					await createDesktopCode(
						await requireFreshUser(request),
						request.body.challenge
					)
				)
	);

	fastify.post<{ Body: { code: string; verifier: string } }>(
		'/api/v1/desktop/sessions',
		{
			schema: {
				body: {
					type: 'object',
					required: ['code', 'verifier'],
					additionalProperties: false,
					properties: {
						code: base64url32,
						verifier: {
							type: 'string',
							pattern: '^[A-Za-z0-9._~-]{43,128}$',
						},
					},
				},
			},
			config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
		},
		async (request, reply) =>
			reply
				.status(201)
				.send(
					await exchangeDesktopCode(
						request.body.code,
						request.body.verifier,
						request
					)
				)
	);
};
