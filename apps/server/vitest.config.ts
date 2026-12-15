import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	resolve: { tsconfigPaths: true },
	test: {
		alias: {
			// src/database.ts builds a MariaDB pool on import; the mock lets
			// the tests run without a database.
			database: new URL('./test/helpers/prisma.ts', import.meta.url)
				.pathname,
			// src/lib/auth.ts starts better-auth against the database.
			'lib/auth': new URL('./test/helpers/auth.ts', import.meta.url)
				.pathname,
		},
		// Needs the real database: `npm run test:int`.
		exclude: ['**/node_modules/**', 'test/integration/**'],
		env: {
			PUBLIC_URL: 'https://vault.example.com',
			// The file store of the test app (the default /data/files does
			// not exist here).
			STORAGE_PATH: join(tmpdir(), 'wirevault-test-files'),
		},
		setupFiles: ['./test/setup.ts'],
		coverage: { exclude: ['src/generated/**'] },
	},
});
