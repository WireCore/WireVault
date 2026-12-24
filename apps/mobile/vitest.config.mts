import { defineConfig } from 'vitest/config';

// Only the pure modules: nothing here may render react-native. expo-sqlite
// runs on Node's own SQLite (src/test-setup.ts). The config plugins run on
// fixtures (plugins/).
export default defineConfig({
	test: {
		environment: 'node',
		include: ['src/**/*.test.ts', 'plugins/**/*.test.mjs'],
		setupFiles: ['src/test-setup.ts'],
	},
});
