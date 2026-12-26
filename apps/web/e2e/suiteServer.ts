import { execFileSync, spawn } from 'node:child_process';
import { connect } from './database';

// The WireVault server of the web, web WireCloud, extension and extension
// WireCloud e2e suites (in the WireCloud suites it starts after the fake
// WireCloud), started from the repository root. The suites share the e2e
// database, each in its own container, so the ports never collide but the
// data would: take the database's suite lock first, then empty the database
// and run the server while holding the lock. The desktop E2E takes the same
// lock itself (apps/desktop/e2e/server.mjs). A second suite stops
// here instead of resetting the first one's data. The lock belongs to this
// process's connection and goes with it.
const LOCK = 'wirevault_e2e_suite';

const connection = await connect();
const [{ got }] = await connection.query<{ got: number | null }[]>(
	'SELECT GET_LOCK(?, 0) AS got',
	[LOCK]
);
if (got !== 1) {
	process.stderr.write(
		`Another e2e suite is running on the e2e database (lock ${LOCK} is taken). Wait until it has finished: the suites share the database and never run at the same time.\n`
	);
	process.exit(1);
}

execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
	cwd: 'apps/server',
	stdio: 'inherit',
});
const server = spawn('node', ['apps/server/dist/server.js'], {
	stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM'] as const)
	process.on(signal, () => server.kill(signal));
server.on('exit', (code) => process.exit(code ?? 1));
