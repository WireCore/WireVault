import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// The screenshots of Phase 7 (`npm run design:shots`): every screen mapped in
// docs/design/boards.md, light and dark, at its board's size, into
// test-results/design/. Not an assertion suite; it only has to get through.

// A photo run: `shot()` (e2e/helpers.ts) takes its pictures only then.
process.env.WIREVAULT_SHOTS = '1';

export default defineConfig({
	...base,
	testIgnore: [],
	testMatch: 'design.spec.ts',
	// The three emergency boards come from the E2E run of emergency.spec.ts
	// with WIREVAULT_SHOTS=1, which needs the server with mail. Playwright empties its output
	// folder when a run starts, so this run keeps its own and leaves
	// test-results/design alone.
	outputDir: 'test-results/.design-run',
	projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
