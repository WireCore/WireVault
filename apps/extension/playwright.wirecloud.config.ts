import { defineConfig } from '@playwright/test';
import wirecloud from '../web/playwright.wirecloud.config';

// The extension in WireCloud mode: the web app's WireCloud setup (the fake
// WireCloud, the server in `AUTH_MODE=wirecloud` on the e2e database), with
// the extension's own specs. Needs the e2e build (`npm run build:e2e`):
// docker compose --profile e2e run --rm wirevault_e2e sh -c 'cd /workspace/apps/extension && npx playwright test -c playwright.wirecloud.config.ts'
// Like every e2e suite here, never next to another one.
export default defineConfig({
	...wirecloud,
	testDir: 'e2e-wirecloud',
	timeout: 120_000,
});
