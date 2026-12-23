import app from './index';
import { SERVER_HOST, SERVER_PORT, TEST_ROUTES, isWireCloud } from 'globals';
import { assertConfig, ConfigError, startupLine } from 'lib/config';
import { initBlobStore } from 'lib/storage';

const start = async () => {
	assertConfig();
	app.log.info(startupLine());
	// Fails fast on a STORAGE_PATH that cannot be written.
	await initBlobStore();
	// Loaded only now: the routes pull in better-auth, which must not see a
	// missing secret before `assertConfig` has named it.
	const { default: router } = await import('./config/routes');

	// Load every plugin before the routes exist: the rate limit only attaches
	// to routes created after it.
	await app.after();

	router(app);

	await app.listen({ port: SERVER_PORT, host: SERVER_HOST });
	if (TEST_ROUTES) {
		app.log.warn(
			'WIREVAULT_TEST_ROUTES=1: test-only routes are on (they end emergency waits at once). Never set this in production.'
		);
	}

	// Attachment files without a record and records without a file: now and
	// once a day.
	const { sweepAttachments } = await import('./services/AttachmentService');
	const sweep = () =>
		void sweepAttachments().catch((error: unknown) =>
			app.log.error(error, 'attachment sweep failed')
		);
	sweep();
	setInterval(sweep, 86_400_000).unref();

	// Expired and used-up Sends, expired requests: now and every 5 minutes.
	const { expireSends } = await import('./services/SendService');
	const { expireRequests } = await import('./services/SendRequestService');
	const expireSent = () =>
		void Promise.all([expireSends(), expireRequests()]).catch(
			(error: unknown) => app.log.error(error, 'send expiry failed')
		);
	expireSent();
	setInterval(expireSent, 300_000).unref();

	// The public 2FA list: now and once a day; failures stay in the log.
	const { refreshDirectory } =
		await import('./services/TwoFactorDirectoryService');
	const tfa = () =>
		void refreshDirectory((error) =>
			app.log.warn({ err: error }, '2fa directory not loaded')
		);
	tfa();
	setInterval(tfa, 86_400_000).unref();

	// Emergency access: requests whose wait has passed are granted, owners
	// reminded halfway; now and every 5 minutes.
	const { tick } = await import('./services/EmergencyService');
	const emergency = () =>
		void tick().catch((error: unknown) =>
			app.log.error(error, 'emergency access timer failed')
		);
	emergency();
	setInterval(emergency, 300_000).unref();

	// The end of WireCloud's read-only time: now and once a day (and after
	// every snapshot).
	if (isWireCloud()) {
		const { expireReadOnly } =
			await import('./services/WireCloudEventService');
		const expire = () =>
			void expireReadOnly().catch((error: unknown) =>
				app.log.error(error, 'WireCloud read-only expiry failed')
			);
		expire();
		setInterval(expire, 86_400_000).unref();
	}
};

// A failing start (a port in use) ends the process with the reason in the log
// instead of an unhandled rejection.
start().catch((error: unknown) => {
	// A configuration problem is a plain line per problem, not a log record.
	if (error instanceof ConfigError) {
		process.stderr.write(`${error.message}\n`);
		process.exit(1);
	}
	app.log.error(error);
	process.exit(1);
});
