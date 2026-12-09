import app from './index';
import { SERVER_HOST, SERVER_PORT } from 'globals';
import { assertConfig } from 'lib/config';

const start = async () => {
	assertConfig();
	// Loaded only now: the routes pull in better-auth, which must not see a
	// missing secret before `assertConfig` has named it.
	const { default: router } = await import('./config/routes');

	// Load every plugin before the routes exist: the rate limit only attaches
	// to routes created after it.
	await app.after();

	router(app);

	await app.listen({ port: SERVER_PORT, host: SERVER_HOST });
};

// A failing start (a port in use) ends the process with the reason in the log
// instead of an unhandled rejection.
start().catch((error: unknown) => {
	app.log.error(error);
	process.exit(1);
});
