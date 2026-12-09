import { defineConfig } from 'vitest/config';

export default defineConfig({
	resolve: { tsconfigPaths: true },
	test: {
		alias: {
			// src/database.ts builds a MariaDB pool on import; the mock lets
			// the tests run without a database.
			database: new URL('./test/helpers/prisma.ts', import.meta.url)
				.pathname,
		},
		setupFiles: ['./test/setup.ts'],
		coverage: { exclude: ['src/generated/**'] },
	},
});
