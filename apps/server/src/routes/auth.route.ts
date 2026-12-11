import { FastifyInstance } from 'fastify';
import { auth } from 'lib/auth';
import { inRegistration, precheck } from 'services/InstanceService';
import { authRequest } from 'services/AuditService';
import { isWireCloud } from 'globals';

/// Everything about accounts is answered by better-auth itself (sign-in,
/// sign-out, session, password reset). This route passes it through, and
/// wraps the sign-up in the registration transaction.
export default (fastify: FastifyInstance) => {
	fastify.route({
		method: ['GET', 'POST'],
		url: '/api/auth/*',
		async handler(request, reply) {
			const url = new URL(request.url, `http://${request.headers.host}`);

			const headers = new Headers();
			Object.entries(request.headers).forEach(([key, value]) => {
				if (value) headers.append(key, value.toString());
			});
			// better-auth reads the address for its rate limit from this
			// header. It is set from what Fastify considers the client's
			// address according to `TRUST_PROXY`: a value sent along by the
			// client would otherwise defeat the limit.
			headers.set('x-forwarded-for', request.ip);

			const req = new Request(url.toString(), {
				method: request.method,
				headers,
				body: request.body ? JSON.stringify(request.body) : undefined,
			});

			const handle = () =>
				authRequest.run(request, () => auth.handler(req));
			let response: Response;
			// In `wirecloud` mode better-auth refuses the sign-up itself (A-OFF).
			if (
				!isWireCloud() &&
				request.method === 'POST' &&
				url.pathname === '/api/auth/sign-up/email'
			) {
				const { inviteToken, orgInvitationId, email } =
					(request.body as {
						inviteToken?: unknown;
						orgInvitationId?: unknown;
						email?: unknown;
					} | null) ?? {};
				// Without the lock: attempts that cannot succeed never queue.
				await precheck(inviteToken, orgInvitationId, email);
				response = await inRegistration(
					inviteToken,
					handle,
					orgInvitationId
				);
			} else {
				response = await handle();
			}

			reply.status(response.status);
			response.headers.forEach((value, key) => {
				// Several cookies would be joined into one header here. The
				// bearer plugin would hand the httpOnly session token to
				// scripts as `set-auth-token`.
				if (key !== 'set-cookie' && key !== 'set-auth-token') {
					reply.header(key, value);
				}
			});
			const cookies = response.headers.getSetCookie();
			if (cookies.length > 0) reply.header('set-cookie', cookies);
			return reply.send(response.body ? await response.text() : null);
		},
	});
};
