import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import { assertTestDatabase } from './test/helpers/testDatabase';

// The tests empty tables: never against the dev or any other database.
assertTestDatabase(process.env.DATABASE_URL);

// Integration tests: the real database (`wirevault_test`, reset by
// `npm run test:int`) and the real better-auth, no mocks.
export default defineConfig({
	resolve: { tsconfigPaths: true },
	test: {
		include: ['test/integration/**/*.int.test.ts'],
		env: {
			DATABASE_URL: process.env.DATABASE_URL,
			PUBLIC_URL: 'https://vault.example.com',
			BETTER_AUTH_SECRET: 'integration-test-secret-0123456789abcdef',
			REGISTRATION: 'invite',
			// The file store of the test app (the default /data/files does
			// not exist here).
			STORAGE_PATH: join(tmpdir(), 'wirevault-test-files'),
		},
		testTimeout: 30_000,
		hookTimeout: 30_000,
	},
});
