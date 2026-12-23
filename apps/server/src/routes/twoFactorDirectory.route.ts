import { FastifyInstance } from 'fastify';
import { requireUser } from 'services/AuthService';
import { directory } from 'services/TwoFactorDirectoryService';

export default (fastify: FastifyInstance) => {
	// The whole list for every client; it never asks per website.
	fastify.get('/api/v1/twofactor-directory', async (request, reply) => {
		await requireUser(request);
		const { domains, etag } = directory();
		reply
			.header('Cache-Control', 'private, max-age=86400')
			.header('ETag', etag);
		if (request.headers['if-none-match'] === etag)
			return reply.code(304).send();
		return { domains };
	});
};
