import { defineConfig } from 'vitest/config';

export default defineConfig({
	// An account setup alone runs Argon2id nine times at the real
	// parameters; a test with two of them nears the default 5 s.
	test: { testTimeout: 30_000 },
});
