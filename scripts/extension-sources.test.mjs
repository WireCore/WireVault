import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(
	dirname(fileURLToPath(import.meta.url)),
	'extension-sources.sh'
);
// The script runs where git is (the host, CI); the dev container has none.
const noGit = spawnSync('git', ['--version']).error ? 'git missing' : false;

// A committed checkout with the script and the extension's package.json,
// removed after the test.
function checkout(t, pkg) {
	const dir = mkdtempSync(join(tmpdir(), 'extension-sources-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, 'scripts'));
	copyFileSync(script, join(dir, 'scripts/extension-sources.sh'));
	mkdirSync(join(dir, 'apps/extension'), { recursive: true });
	writeFileSync(join(dir, 'apps/extension/package.json'), pkg);
	const git = (...args) =>
		execFileSync(
			'git',
			['-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
			{ cwd: dir }
		);
	git('init', '-q');
	git('add', '.');
	git('commit', '-qm', 'fixture');
	return dir;
}

const run = (dir) =>
	spawnSync('sh', ['scripts/extension-sources.sh'], {
		cwd: dir,
		encoding: 'utf8',
	});

const output = (dir) => join(dir, 'apps/extension/.output');

test('names the zip after the version', { skip: noGit }, (t) => {
	const dir = checkout(t, '{\n\t"name": "x",\n\t"version": "1.2.3"\n}\n');
	const r = run(dir);
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(readdirSync(output(dir)), [
		'wirevault-extension-1.2.3-sources.zip',
	]);
});

test('refuses without a version and writes no zip', { skip: noGit }, (t) => {
	const dir = checkout(t, '{\n\t"name": "x"\n}\n');
	const r = run(dir);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /version/);
	assert.ok(
		!existsSync(output(dir)) || readdirSync(output(dir)).length === 0
	);
});
