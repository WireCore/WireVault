import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
	existsSync,
	mkdtempSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	VERSION_FILES,
	checkVersions,
	isValidVersion,
	setVersion,
} from './version.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function fixture(versions) {
	const dir = mkdtempSync(join(tmpdir(), 'version-'));
	VERSION_FILES.forEach((file, i) => {
		const v = versions.at(i) ?? versions[0];
		mkdirSync(dirname(join(dir, file)), { recursive: true });
		writeFileSync(
			join(dir, file),
			file.endsWith('.json')
				? JSON.stringify({ name: 'x', version: v }, null, '\t')
				: `[package]\nname = "x"\nversion = "${v}"\n`
		);
	});
	return dir;
}

test('check reports every file that differs', () => {
	const n = VERSION_FILES.length;
	const dir = fixture(['0.1.0', ...Array(n - 1).fill('0.2.0')]);
	const { version, diffs } = checkVersions(dir);
	assert.equal(version, '0.1.0');
	assert.deepEqual(
		diffs.map((d) => d.file),
		VERSION_FILES.slice(1)
	);
	assert.equal(checkVersions(fixture(['0.1.0'])).diffs.length, 0);
});

test('check --tag fails for v0.1.0 and for a different version', () => {
	const dir = fixture(['0.1.0']);
	assert.equal(checkVersions(dir, '0.1.0').diffs.length, 0);
	assert.notEqual(checkVersions(dir, 'v0.1.0').diffs.length, 0);
	assert.notEqual(checkVersions(dir, '0.1.1').diffs.length, 0);
});

test('set rejects 0.1, v0.1.0 and 0.1.0-beta', () => {
	for (const bad of ['0.1', 'v0.1.0', '0.1.0-beta']) {
		assert.equal(isValidVersion(bad), false, bad);
		assert.throws(() =>
			execFileSync(
				'node',
				[join(root, 'scripts/version.mjs'), 'set', bad],
				{
					stdio: 'pipe',
				}
			)
		);
	}
	assert.equal(isValidVersion('0.1.0'), true);
	assert.equal(isValidVersion('0.1.0-rc.2'), true);
});

test('the list of version files covers every workspace package.json, every crate Cargo.toml and the Tauri app', () => {
	const expected = [];
	for (const dir of ['apps', 'packages'])
		for (const d of readdirSync(join(root, dir))) {
			expected.push(`${dir}/${d}/package.json`);
			if (existsSync(join(root, dir, d, 'src-tauri')))
				expected.push(
					`${dir}/${d}/src-tauri/Cargo.toml`,
					`${dir}/${d}/src-tauri/tauri.conf.json`
				);
		}
	for (const d of readdirSync(join(root, 'crates')))
		expected.push(`crates/${d}/Cargo.toml`);
	assert.deepEqual([...VERSION_FILES].sort(), expected.sort());
});

// The WiX .msi rejects a pre-release that is not a number ("rc.1"); NSIS
// drops it from the file version (tauri-bundler 2.11, VIProductVersion
// X.Y.Z.0). So Windows bundles NSIS only.
test('an rc version gives a tauri.conf.json that bundles NSIS and no msi', () => {
	const dir = fixture(['0.1.0']);
	const conf = 'apps/desktop/src-tauri/tauri.conf.json';
	writeFileSync(join(dir, conf), readFileSync(join(root, conf)));
	setVersion(dir, '1.2.3-rc.4');
	const tauri = JSON.parse(readFileSync(join(dir, conf), 'utf8'));
	assert.equal(tauri.version, '1.2.3-rc.4');
	assert.ok(Array.isArray(tauri.bundle.targets), 'not "all"');
	assert.ok(tauri.bundle.targets.includes('nsis'));
	assert.ok(!tauri.bundle.targets.includes('msi'));
});
