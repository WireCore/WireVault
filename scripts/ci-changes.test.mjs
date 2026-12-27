import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { areas } from './ci-changes.mjs';

test('docs only touches no area', () => {
	assert.deepEqual(
		Object.values(areas(['docs/mobile.md', 'README.md'], { all: false })),
		Array(7).fill(false)
	);
});

test('all, a workflow or a lockfile turns on every area', () => {
	for (const [files, all] of [
		[[], true],
		[['.github/workflows/ci.yml'], false],
		[['package-lock.json'], false],
		[['Cargo.lock'], false],
		[['rust-toolchain.toml'], false],
		[['scripts/ci-changes.mjs'], false],
	])
		assert.ok(Object.values(areas(files, { all })).every(Boolean));
});

test('the core reaches every client', () => {
	const a = areas(['crates/core/src/lib.rs'], { all: false });
	assert.ok(
		a.rust && a.web && a.extension && a.desktop && a.mobile && a.image
	);
});

test('shared packages reach every client but not rust', () => {
	const a = areas(['packages/client/src/stores/items.ts'], { all: false });
	assert.ok(
		a.web &&
			a.extension &&
			a.desktop &&
			a.mobile &&
			a.image &&
			a.server &&
			!a.rust
	);
});

test('the mobile app alone', () => {
	assert.deepEqual(areas(['apps/mobile/src/lib/perf.ts'], { all: false }), {
		rust: false,
		server: false,
		web: false,
		extension: false,
		desktop: false,
		mobile: true,
		image: false,
	});
});

test('the server reaches its e2e users and the image', () => {
	const a = areas(['apps/server/src/app.ts'], { all: false });
	assert.ok(
		a.server &&
			a.web &&
			a.extension &&
			a.image &&
			!a.mobile &&
			!a.desktop &&
			!a.rust
	);
});

test('the desktop crate is checked by the rust job', () => {
	assert.ok(
		areas(['apps/desktop/src-tauri/src/main.rs'], { all: false }).rust
	);
});

test('the cargo config turns on every area', () => {
	assert.ok(
		Object.values(areas(['.cargo/config.toml'], { all: false })).every(
			Boolean
		)
	);
});

test('the cli reaches the web e2e through its path dependencies', () => {
	assert.ok(areas(['crates/ssh-agent-proto/src/lib.rs'], { all: false }).web);
});

test('the wasm script reaches the image and the desktop jobs', () => {
	const a = areas(['scripts/build-wasm.sh'], { all: false });
	assert.ok(a.image && a.desktop);
});

test('the helper scripts reach their jobs', () => {
	const c = (f) => areas([f], { all: false });
	assert.ok(c('scripts/check-send-bundle.mjs').web);
	assert.ok(c('scripts/check-send-bundle.mjs').image);
	assert.ok(c('scripts/extension-zip.mjs').extension);
});

function run(env) {
	const out = join(mkdtempSync(join(tmpdir(), 'ci-changes-')), 'out');
	const r = spawnSync('node', ['scripts/ci-changes.mjs'], {
		env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, ...env },
		encoding: 'utf8',
	});
	assert.equal(r.status, 0, r.stderr);
	return readFileSync(out, 'utf8').trim().split('\n');
}

test('a tag turns on every area', () => {
	const l = run({ GITHUB_REF_TYPE: 'tag', BASE: 'HEAD' });
	assert.equal(l.length, 7);
	assert.ok(l.every((x) => x.endsWith('=true')));
});

test('an empty base turns on every area', () => {
	const l = run({ BASE: '' });
	assert.equal(l.length, 7);
	assert.ok(l.every((x) => x.endsWith('=true')));
});
