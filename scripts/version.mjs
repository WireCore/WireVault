// Single tool for the release version: `check [--tag <tag>]` and `set <version>`.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Listed explicitly on purpose; version.test.mjs checks it against the real workspaces.
export const VERSION_FILES = [
	'apps/desktop/package.json',
	'apps/desktop/src-tauri/Cargo.toml',
	'apps/desktop/src-tauri/tauri.conf.json',
	'apps/extension/package.json',
	'apps/mobile/package.json',
	'apps/server/package.json',
	'apps/web/package.json',
	'packages/client/package.json',
	'packages/core-wasm/package.json',
	'packages/ui/package.json',
	'crates/cli/Cargo.toml',
	'crates/core/Cargo.toml',
	'crates/core-native/Cargo.toml',
	'crates/core-wasm/Cargo.toml',
	'crates/desktop-ipc/Cargo.toml',
	'crates/local-listen/Cargo.toml',
	'crates/reference/Cargo.toml',
	'crates/ssh-agent-proto/Cargo.toml',
];

// Same pattern as the release tag trigger (no "v").
const TAG_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+|)$/;
// First version line: top-level in package.json (tab-indented), under [package] in Cargo.toml.
const JSON_VERSION = /^(\t"version": ")([^"]*)(")/m;
const TOML_VERSION = /^(version = ")([^"]*)(")/m;

export const isValidVersion = (v) => TAG_PATTERN.test(v);

const re = (file) => (file.endsWith('.json') ? JSON_VERSION : TOML_VERSION);

export function readVersion(root, file) {
	return readFileSync(join(root, file), 'utf8').match(re(file))?.[2];
}

// Returns the first file's version and every file that differs from it (or from the tag).
export function checkVersions(root, tag) {
	const versions = VERSION_FILES.map((file) => ({
		file,
		version: readVersion(root, file),
	}));
	const version = versions[0].version;
	const want = tag ?? version;
	const diffs = versions.filter((v) => v.version !== want);
	if (tag !== undefined && !isValidVersion(tag))
		diffs.push({ file: '--tag', version: tag });
	return { version, diffs };
}

export function setVersion(root, version) {
	if (!isValidVersion(version))
		throw new Error(
			`invalid version "${version}", expected X.Y.Z or X.Y.Z-rc.N`
		);
	for (const file of VERSION_FILES) {
		const path = join(root, file);
		const text = readFileSync(path, 'utf8');
		if (!re(file).test(text))
			throw new Error(`no version found in ${file}`);
		writeFileSync(path, text.replace(re(file), `$1${version}$3`));
	}
}

function main(args) {
	const root = join(dirname(fileURLToPath(import.meta.url)), '..');
	const [cmd, arg, extra] = args;
	if (cmd === 'check') {
		const tag = arg === '--tag' ? extra : undefined;
		if (arg === '--tag' && tag === undefined)
			throw new Error('--tag needs a value');
		const { version, diffs } = checkVersions(root, tag);
		if (diffs.length) {
			for (const d of diffs)
				console.error(
					`${d.file}: ${d.version} (expected ${tag ?? version})`
				);
			process.exit(1);
		}
		console.log(version);
	} else if (cmd === 'set') {
		setVersion(root, arg);
		const run = (c, a) =>
			execFileSync(c, a, { cwd: root, stdio: 'inherit' });
		run('npm', ['install', '--package-lock-only']);
		run('cargo', ['update', '-w']);
		console.log(arg);
	} else {
		throw new Error(
			'usage: version.mjs check [--tag <tag>] | set <X.Y.Z[-rc.N]>'
		);
	}
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	try {
		main(process.argv.slice(2));
	} catch (e) {
		console.error(e.message);
		process.exit(1);
	}
}
