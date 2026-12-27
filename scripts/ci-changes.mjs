// Decides which CI areas a change touches, for the `changes` job of ci.yml.
// When in doubt an area runs too: the lists are generous on purpose.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Any of these turns on every area.
const EVERYTHING = [
	/^\.github\/workflows\//,
	/^package(-lock)?\.json$/,
	/^Cargo\.(toml|lock)$/,
	/^rust-toolchain\.toml$/,
	// Read by every Cargo build, also the image's.
	/^\.cargo\//,
	/^scripts\/ci-changes\.mjs$/,
];

const WASM_INPUTS = [
	'crates/core/',
	'crates/core-wasm/',
	'scripts/build-wasm.sh',
];

// Path prefixes (or whole file names) as patterns.
const prefixes = (list) =>
	list.map((p) => new RegExp(`^${p.replace(/\./g, '\\.')}`));

const PATTERNS = {
	rust: prefixes([
		'crates/',
		'apps/desktop/src-tauri/',
		'scripts/cli-tls-check.sh',
	]),
	server: prefixes(['apps/server/', 'packages/']),
	web: prefixes([
		'apps/web/',
		'apps/server/',
		'packages/',
		// The CLI binary the e2e run has path dependencies on other crates.
		'crates/',
		'scripts/check-send-bundle.mjs',
		...WASM_INPUTS,
	]),
	extension: prefixes([
		'apps/extension/',
		'scripts/extension-zip.mjs',
		'apps/web/',
		'apps/server/',
		'packages/',
		...WASM_INPUTS,
	]),
	// The pattern the desktop jobs always used.
	desktop: prefixes([
		'apps/desktop/',
		'apps/web/',
		'packages/',
		'crates/',
		'scripts/desktop-tls-check.sh',
		'scripts/build-wasm.sh',
	]),
	mobile: prefixes([
		'apps/mobile/',
		'packages/',
		'crates/core-native/',
		...WASM_INPUTS,
	]),
	// smoke-image.sh only uses docker, it reads no other file.
	image: prefixes([
		'apps/server/',
		'apps/web/',
		'packages/',
		...WASM_INPUTS,
		'scripts/check-send-bundle.mjs',
		'.docker/',
		'.dockerignore',
		'scripts/smoke-image.sh',
	]),
};

export function areas(files, { all }) {
	const everything =
		all || files.some((f) => EVERYTHING.some((r) => r.test(f)));
	return Object.fromEntries(
		Object.entries(PATTERNS).map(([name, rs]) => [
			name,
			everything || files.some((f) => rs.some((r) => r.test(f))),
		])
	);
}

function git(...args) {
	return execFileSync('git', args, { encoding: 'utf8' });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	const base = process.env.BASE ?? '';
	let all = process.env.GITHUB_REF_TYPE === 'tag' || base === '';
	if (!all) {
		try {
			git('cat-file', '-e', `${base}^{commit}`);
		} catch {
			all = true;
		}
	}
	const files = all
		? []
		: git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD')
				.split('\0')
				.filter(Boolean);
	const lines = Object.entries(areas(files, { all })).map(
		([k, v]) => `${k}=${v}`
	);
	console.log(lines.join('\n'));
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
}
