import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseNotes } from './release-notes.mjs';

const script = join(
	dirname(fileURLToPath(import.meta.url)),
	'release-notes.mjs'
);
const changelog = `# Changelog

## [0.2.0-rc.1] - 2027-01-02

### Fixed

- rc fix.

## [0.1.0] - 2026-12-09

### Added

- first thing.
`;

test('returns the matching section only, with pull commands and docs links', () => {
	const notes = releaseNotes(changelog, '0.1.0');
	assert.match(notes, /- first thing\./);
	assert.doesNotMatch(notes, /rc fix/);
	assert.doesNotMatch(notes, /## \[/);
	assert.match(notes, /docker pull wirecore\/wirevault:0\.1\.0/);
	assert.match(notes, /docker pull ghcr\.io\/wirecore\/wirevault:0\.1\.0/);
	assert.match(notes, /docs\/self-hosting\.md/);
	assert.match(notes, /blob\/0\.1\.0\/docs\/desktop\.md/);
	assert.match(notes, /`wirevault-0\.1\.0-<platform>`/);
	assert.match(notes, /blob\/0\.1\.0\/docs\/cli\.md/);
});

test('finds an rc section and stops at the next heading', () => {
	const notes = releaseNotes(changelog, '0.2.0-rc.1');
	assert.match(notes, /rc fix/);
	assert.doesNotMatch(notes, /first thing/);
});

test('missing section gives undefined', () => {
	assert.equal(releaseNotes(changelog, '0.3.0'), undefined);
});

test('cli: real changelog works, missing section exits 1', () => {
	// The newest released section of the real CHANGELOG.md, whatever it is.
	const real = readFileSync(
		new URL('../CHANGELOG.md', import.meta.url),
		'utf8'
	);
	const version = /^## \[(\d[^\]]*)\]/m.exec(real)[1];
	const ok = spawnSync('node', [script, version], { encoding: 'utf8' });
	assert.equal(ok.status, 0);
	assert.match(
		ok.stdout,
		new RegExp(`wirevault:${version.replace(/\./g, '\\.')}`)
	);
	const missing = spawnSync('node', [script, '9.9.9'], { encoding: 'utf8' });
	assert.equal(missing.status, 1);
	const none = spawnSync('node', [script], { encoding: 'utf8' });
	assert.equal(none.status, 1);
});
