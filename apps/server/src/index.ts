import dotenv from 'dotenv';
dotenv.config({ quiet: true });

import fastify, { type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { resolve } from 'node:path';

import { LOG_LEVEL, RATE_LIMIT_MAX, TRUST_PROXY, WEB_ROOT } from 'globals';
import { loggerOptions } from 'lib/logger';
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
	logger: loggerOptions(LOG_LEVEL),
	trustProxy: trustProxy(TRUST_PROXY),
});

app.register(cors, { origin: false });
// The page needs wasm and a same-origin worker, nothing inline and nothing
// from elsewhere. `connect-src 'self'` keeps the page from calling out.
app.register(helmet, {
	contentSecurityPolicy: {
		useDefaults: false,
		directives: {
			'default-src': ["'self'"],
			'script-src': ["'self'", "'wasm-unsafe-eval'"],
			'worker-src': ["'self'"],
			'style-src': ["'self'"],
			// `blob:`: the in-memory preview of an image attachment.
			'img-src': ["'self'", 'data:', 'blob:'],
			'connect-src': ["'self'"],
			'object-src': ["'none'"],
			'base-uri': ["'none'"],
			'frame-ancestors': ["'none'"],
		},
	},
});
// Applies to the API only: the probe and the web app's files are not limited.
app.register(rateLimit, {
	max: Number(RATE_LIMIT_MAX) || 600,
	timeWindow: '1 minute',
	// The routed path counts too: find-my-way decodes `/%61pi/` to `/api/`.
	allowList: (request) =>
		!(
			request.routeOptions.url?.startsWith('/api/') ||
			request.url.startsWith('/api/')
		),
	errorResponseBuilder: (_request, context) =>
		new HttpError(
			429,
			ErrorCodes.RATE_LIMITED,
			`Too many requests, retry in ${context.after}`
		),
});

// The web app, only when there is a build to serve.
if (WEB_ROOT) {
	app.register(fastifyStatic, { root: resolve(WEB_ROOT) });
}

// Every route only throws — what becomes of that is decided in this one place.
// Fastify's own schema validation ends up here too, with `validation` set.
app.setErrorHandler((error, _request, reply) => {
	if ((error as { validation?: unknown }).validation) {
		return reply.status(400).send({
			code: ErrorCodes.INVALID_PAYLOAD,
			detail: (error as Error).message,
		});
	}
	// A body over the route's `bodyLimit`, or of a type no parser takes.
	const status = (error as { statusCode?: number }).statusCode;
	if (status === 413 || status === 415) {
		return reply.status(status).send({ code: ErrorCodes.INVALID_PAYLOAD });
	}
	return sendError(reply, error);
});

// Client-side routes get the app; anything else that is missing is a JSON 404.
app.setNotFoundHandler((request, reply) => {
	const { url } = request;
	if (
		WEB_ROOT &&
		request.method === 'GET' &&
		url !== '/health' &&
		!url.startsWith('/api/') &&
		// WireCloud's paths, which `local` mode does not have, and every other
		// well-known address (an app page there would read as a hit).
		!url.startsWith('/wc/') &&
		!url.startsWith('/.well-known/')
	) {
		// A Send or a Reverse Send request: the small page without the vault
		// app (`send.html`). Helmet's CSP and `Referrer-Policy: no-referrer`
		// apply as everywhere.
		if (/^\/[sr]\/[^/?#]+\/?(\?|$)/.test(url))
			return reply.sendFile('send.html');
		return reply.sendFile('index.html');
	}
	return sendError(reply, new HttpError(404, ErrorCodes.NOT_FOUND));
});

export default app;
export { app };
