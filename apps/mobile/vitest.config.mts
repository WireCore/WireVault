import { defineConfig } from 'vitest/config';

// Only the pure modules: nothing here may render react-native. expo-sqlite
// runs on Node's own SQLite (src/test-setup.ts).
export default defineConfig({
	test: {
		environment: 'node',
		include: ['src/**/*.test.ts'],
		setupFiles: ['src/test-setup.ts'],
	},
});
