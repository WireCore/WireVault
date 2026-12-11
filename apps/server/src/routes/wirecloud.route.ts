import { FastifyInstance } from 'fastify';
import { WIRECLOUD_AUDIENCE, WIRECLOUD_URL } from 'globals';
import { CONTRACT_VERSION, EVENT_TYPES, ROLE_KEYS } from 'lib/wirecloud';

/// Only registered in `wirecloud` mode (see config/routes.ts).
export default (fastify: FastifyInstance) => {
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
};
