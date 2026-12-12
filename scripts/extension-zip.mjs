// Builds the store packages: Chrome/Edge and Firefox (the sources zip: extension-sources.sh).
// Never with WIREVAULT_E2E_HOSTS: that adds the test hosts to the manifest.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkBuildDir } from './extension-check.mjs';

if (process.env.WIREVAULT_E2E_HOSTS)
	throw new Error('WIREVAULT_E2E_HOSTS is set: not a store build');

const cwd = join(dirname(fileURLToPath(import.meta.url)), '../apps/extension');

// Hash of the generated placeholder icons (public/icons/*.png, sizes in order).
const PLACEHOLDER_ICONS =
	'd056a920d1c7f5fb3753406b228e8780e1590a543ac4835b4074a757f977d653';
const icons = createHash('sha256');
for (const size of [128, 16, 32, 48, 96])
	icons.update(readFileSync(join(cwd, `public/icons/${size}.png`)));
if (
	icons.digest('hex') === PLACEHOLDER_ICONS &&
	!process.env.WIREVAULT_ALLOW_PLACEHOLDER_ICONS
)
	throw new Error(
		'public/icons still holds the placeholder icons: replace them, or set WIREVAULT_ALLOW_PLACEHOLDER_ICONS=1 for a local test package'
	);

for (const args of [['zip'], ['zip', '-b', 'firefox', '--mv3']])
	execFileSync('npx', ['wxt', ...args], { cwd, stdio: 'inherit' });

const problems = ['chrome-mv3', 'firefox-mv3'].flatMap((d) =>
	checkBuildDir(join(cwd, '.output', d)).map((p) => `${d}: ${p}`)
);
if (problems.length)
	throw new Error(`not a store build:\n${problems.join('\n')}`);
