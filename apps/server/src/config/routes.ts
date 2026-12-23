import { FastifyInstance } from 'fastify';
import adminRoutes from 'routes/admin.route';
import attachmentRoutes from 'routes/attachments.route';
import authRoutes from 'routes/auth.route';
import breachRoutes from 'routes/breach.route';
import desktopRoutes from 'routes/desktop.route';
import emergencyRoutes, { emergencyTestRoutes } from 'routes/emergency.route';
import extensionRoutes from 'routes/extension.route';
import folderRoutes from 'routes/folders.route';
import instanceRoutes from 'routes/instance.route';
import itemGrantRoutes from 'routes/itemGrants.route';
import itemRoutes from 'routes/items.route';
import keyRequestRoutes from 'routes/keyRequests.route';
import keysRoutes from 'routes/keys.route';
import orgRoutes from 'routes/orgs.route';
import provisionerRoutes from 'routes/provisioner.route';
import recoveryRoutes from 'routes/recovery.route';
import publicSendRoutes from 'routes/publicSend.route';
import rotationRoutes from 'routes/rotation.route';
import securityMailRoutes from 'routes/securityMails.route';
import sendRoutes from 'routes/send.route';
import serviceAccountRoutes from 'routes/serviceAccounts.route';
import sessionRoutes from 'routes/sessions.route';
import syncRoutes from 'routes/sync.route';
import teamRoutes from 'routes/teams.route';
import twoFactorDirectoryRoutes from 'routes/twoFactorDirectory.route';
import vaultRoutes from 'routes/vaults.route';
import webhookRoutes from 'routes/webhooks.route';
import wirecloudRoutes from 'routes/wirecloud.route';
import { isWireCloud, TEST_ROUTES } from 'globals';

// `hide` is read by @fastify/swagger, which is not installed (yet); the route
// already carries the flag for when the API documentation arrives.
declare module 'fastify' {
	interface FastifySchema {
		hide?: boolean;
	}
}

export default (fastify: FastifyInstance) => {
	// For the probes in Kubernetes: answers as soon as the server accepts
	// requests. Does not appear in the API documentation.
	fastify.get('/health', { schema: { hide: true } }, async () => ({
		status: 'ok',
	}));

	adminRoutes(fastify);
	authRoutes(fastify);
	breachRoutes(fastify);
	desktopRoutes(fastify);
	extensionRoutes(fastify);
	instanceRoutes(fastify);
	keysRoutes(fastify);
	orgRoutes(fastify);
	provisionerRoutes(fastify);
	serviceAccountRoutes(fastify);
	teamRoutes(fastify);
	keyRequestRoutes(fastify);
	recoveryRoutes(fastify);
	sessionRoutes(fastify);
	securityMailRoutes(fastify);
	webhookRoutes(fastify);
	syncRoutes(fastify);
	twoFactorDirectoryRoutes(fastify);
	vaultRoutes(fastify);
	rotationRoutes(fastify);
	itemRoutes(fastify);
	itemGrantRoutes(fastify);
	attachmentRoutes(fastify);
	folderRoutes(fastify);
	sendRoutes(fastify);
	publicSendRoutes(fastify);
	emergencyRoutes(fastify);
	// Absent unless WIREVAULT_TEST_ROUTES=1: a 404 like any unknown path.
	if (TEST_ROUTES) emergencyTestRoutes(fastify);
	// Not there at all in `local` mode: a 404 like any unknown path.
	if (isWireCloud()) wirecloudRoutes(fastify);
};
