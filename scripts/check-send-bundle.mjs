// Fails the build when the public Send page (`send.html`) pulls in code of
// the vault app: stores, the router, storage, or any API route but the
// public ones. Run after `vite build --mode send` (the web app's build
// script). Pass files to check others (the app's own bundle must fail: a
// self-check).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const assets = fileURLToPath(
	new URL('../apps/web/dist/assets', import.meta.url)
);
const files =
	process.argv.length > 2
		? process.argv.slice(2)
		: readdirSync(assets)
				.filter((f) => /^send(\.worker)?-.*\.js$/.test(f))
				.map((f) => join(assets, f));
if (!files.length) throw new Error('no send bundle in dist/assets');

const banned = [
	['pinia', /pinia/],
	['vue-router', /createRouter|createWebHistory/],
	['IndexedDB', /indexedDB/],
	['web storage', /localStorage|sessionStorage|document\.cookie/],
	['the key proof', /withProof/],
	['better-auth', /better-auth|\/api\/auth\//],
	['a signed-in API route', /\/api\/v1\/(?!public\/)/],
];
let failed = false;
for (const file of files) {
	const code = readFileSync(file, 'utf8');
	for (const [what, pattern] of banned)
		if (pattern.test(code)) {
			console.error(`${file}: contains ${what} (${pattern})`);
			failed = true;
		}
}
if (failed) process.exit(1);
console.log(`send bundle isolated: ${files.join(', ')}`);
