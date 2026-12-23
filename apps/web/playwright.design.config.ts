import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// The screenshots of Phase 7 (`npm run design:shots`): every screen mapped in
// docs/design/boards.md, light and dark, at its board's size, into
// test-results/design/. Not an assertion suite; it only has to get through.
export default defineConfig({
	...base,
	testIgnore: [],
	testMatch: 'design.spec.ts',
	projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
