// Builds the store packages: Chrome/Edge and Firefox (plus the Firefox sources zip).
// Never with WIREVAULT_E2E_HOSTS: that adds the test hosts to the manifest.
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.WIREVAULT_E2E_HOSTS)
	throw new Error('WIREVAULT_E2E_HOSTS is set: not a store build');

const cwd = join(dirname(fileURLToPath(import.meta.url)), '../apps/extension');
for (const args of [['zip'], ['zip', '-b', 'firefox', '--mv3']])
	execFileSync('npx', ['wxt', ...args], { cwd, stdio: 'inherit' });
