import type { FastifyRequest } from 'fastify';

/// Reset links (`/reset-password/<token>`) and invitation or verification
/// links (`?invite=<token>`, `?token=<jwt>`) carry secrets; the request logs
/// must not.
export function redactUrl(url: string): string {
	return url
		.replace(/^(\/reset-password\/)[^/?#]+/, '$1[redacted]')
		.replace(/([?&](?:invite|token)=)[^&#]*/g, '$1[redacted]');
}

export const loggerOptions = (level: string) => ({
	level,
	serializers: {
		// Fastify's own `req` fields, with the url redacted.
		req: (request: FastifyRequest) => ({
			method: request.method,
			url: redactUrl(request.url),
			host: request.host,
			remoteAddress: request.ip,
			remotePort: request.socket?.remotePort,
		}),
	},
});
