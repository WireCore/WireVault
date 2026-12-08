import dotenv from 'dotenv';
dotenv.config({ quiet: true });

import fastify, { type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';

import { LOG_LEVEL, RATE_LIMIT_MAX, TRUST_PROXY } from 'globals';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError, sendError } from 'utils/http';

/// `TRUST_PROXY` the way Fastify understands it. Without a value the server
/// trusts nobody: then the address the connection comes from counts, and an
/// `X-Forwarded-For` sent along changes nothing about that.
function trustProxy(
	value: string | undefined
): FastifyServerOptions['trustProxy'] {
	if (!value) return false;
	if (value === 'true') return true;
	if (/^\d+$/.test(value)) {
		const hops = Number(value);
		return (_address, hop) => hop < hops;
	}
	return value;
}

const app = fastify({
	logger: { level: LOG_LEVEL },
	trustProxy: trustProxy(TRUST_PROXY),
});

app.register(cors, { origin: false });
app.register(helmet, { contentSecurityPolicy: false });
// Applies to every route except the probe.
app.register(rateLimit, {
	max: Number(RATE_LIMIT_MAX) || 600,
	timeWindow: '1 minute',
	allowList: (request) => request.url === '/health',
	errorResponseBuilder: (_request, context) =>
		new HttpError(
			429,
			ErrorCodes.RATE_LIMITED,
			`Too many requests, retry in ${context.after}`
		),
});

// Every route only throws — what becomes of that is decided in this one place.
// Fastify's own schema validation ends up here too, with `validation` set.
app.setErrorHandler((error, _request, reply) => {
	if ((error as { validation?: unknown }).validation) {
		return reply.status(400).send({
			code: ErrorCodes.INVALID_PAYLOAD,
			detail: (error as Error).message,
		});
	}
	return sendError(reply, error);
});

export default app;
export { app };
