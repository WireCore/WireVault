import app from './index';
import router from './config/routes';
import { SERVER_HOST, SERVER_PORT } from 'globals';

const start = async () => {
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
