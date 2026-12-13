import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	ENDPOINT,
	PLATFORMS,
	checkConfig,
	checkLatest,
	updaterConfig,
} from './updater.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'updater.mjs');
const b64 = (s) => Buffer.from(s).toString('base64');
const text = (s) => Buffer.from(s, 'base64').toString('utf8');

// A key pair made for this run, shaped like `tauri signer` output: the
// public key file, and .sig files as `tauri build` writes them, both with the
// pair's random 8-byte key id (the signature bytes are not checked here).
function pair() {
	const id = randomBytes(8);
	const line = (alg, n) =>
		Buffer.concat([Buffer.from(alg), id, randomBytes(n)]).toString(
			'base64'
		);
	return {
		pubkey: b64(
			`untrusted comment: minisign public key: ${id.toString('hex').toUpperCase()}\n${line('Ed', 32)}\n`
		),
		sig: (file, version) =>
			b64(
				`untrusted comment: signature from tauri secret key\n${line('ED', 64)}\ntrusted comment: timestamp:1797170507\tfile:${file}\tversion:${version}\n${randomBytes(64).toString('base64')}\n`
			),
	};
}
const KEYS = pair();
const PUBKEY = KEYS.pubkey;
const sig = KEYS.sig;
const SECRET = b64(
	`untrusted comment: rsign encrypted secret key\n${b64('x'.repeat(158))}\n`
);

const FILES = new Map([
	['.AppImage', 'WireVault_1.2.3_amd64.AppImage'],
	['.deb', 'WireVault_1.2.3_amd64.deb'],
	['.rpm', 'WireVault-1.2.3-1.x86_64.rpm'],
	['-setup.exe', 'WireVault_1.2.3_x64-setup.exe'],
	['.app.tar.gz', 'WireVault.app.tar.gz'],
]);

function latest(version = '1.2.3', signer = sig) {
	const platforms = Object.fromEntries(
		Object.entries(PLATFORMS).map(([k, suffix]) => [
			k,
			{
				url: `https://api.github.com/repos/WireCore/WireVault/releases/assets/${k.length}`,
				signature: signer(FILES.get(suffix), version),
			},
		])
	);
	return { version, notes: '', pub_date: '2026-12-13T00:00:00Z', platforms };
}

test('the release config carries the key, an https endpoint and signed versions', () => {
	const config = updaterConfig(` ${PUBKEY}\n`);
	assert.deepEqual(config, {
		bundle: { createUpdaterArtifacts: true },
		plugins: {
			updater: {
				pubkey: PUBKEY,
				endpoints: [ENDPOINT],
				requireSignedVersion: true,
				windows: { installMode: 'passive' },
			},
		},
	});
	assert.match(ENDPOINT, /^https:\/\//);
});

test('a missing, empty or wrong key fails the release', () => {
	for (const bad of [undefined, '', '  ', 'not base64 at all', SECRET])
		assert.throws(() => updaterConfig(bad), /pubkey/, String(bad));
});

test('an http, missing or malformed endpoint fails the release', () => {
	const withEndpoints = (endpoints) => {
		const config = updaterConfig(PUBKEY);
		config.plugins.updater.endpoints = endpoints;
		return config;
	};
	for (const bad of [
		undefined,
		[],
		['http://github.com/latest.json'],
		[ENDPOINT, 'http://example.com/latest.json'],
		['not a url'],
		ENDPOINT,
	])
		assert.throws(() => checkConfig(withEndpoints(bad)), /endpoints/);
	const config = updaterConfig(PUBKEY);
	config.bundle.createUpdaterArtifacts = false;
	assert.throws(() => checkConfig(config), /createUpdaterArtifacts/);
});

test('latest.json passes with every installer signed for its version', () => {
	assert.deepEqual(checkLatest(latest(), '1.2.3', PUBKEY), []);
	assert.deepEqual(
		checkLatest(latest('1.2.3-rc.1'), '1.2.3-rc.1', PUBKEY),
		[]
	);
});

test('latest.json fails on a missing installer, a wrong file, version or url', () => {
	const missing = latest();
	delete missing.platforms['linux-x86_64-deb'];
	assert.deepEqual(checkLatest(missing, '1.2.3', PUBKEY), [
		'linux-x86_64-deb: missing',
	]);

	// A .deb install offered the AppImage.
	const appimage = latest();
	appimage.platforms['linux-x86_64-deb'] = appimage.platforms['linux-x86_64'];
	assert.match(
		checkLatest(appimage, '1.2.3', PUBKEY).join(),
		/linux-x86_64-deb: signed file .*AppImage is not \.deb/
	);

	// An older release's file behind a newer version number.
	const old = latest();
	old.platforms['windows-x86_64-nsis'].signature = sig(
		'WireVault_1.2.2_x64-setup.exe',
		'1.2.2'
	);
	assert.match(
		checkLatest(old, '1.2.3', PUBKEY).join(),
		/windows-x86_64-nsis: signed for version 1\.2\.2/
	);

	// Signed without a version (an old CLI).
	const unversioned = latest();
	unversioned.platforms['darwin-aarch64'].signature = b64(
		text(sig('WireVault.app.tar.gz', 'X')).replace('\tversion:X', '')
	);
	assert.match(
		checkLatest(unversioned, '1.2.3', PUBKEY).join(),
		/darwin-aarch64: signed for version undefined/
	);

	const http = latest();
	http.platforms['linux-x86_64-rpm'].url = 'http://example.com/x.rpm';
	assert.deepEqual(checkLatest(http, '1.2.3', PUBKEY), [
		'linux-x86_64-rpm: url is not https',
	]);

	assert.deepEqual(
		checkLatest(latest(), '1.2.4', PUBKEY)[0],
		'version is 1.2.3, expected 1.2.4'
	);
});

test('latest.json signed by another key pair than the update key fails', () => {
	const other = pair();
	assert.deepEqual(
		checkLatest(latest('1.2.3', other.sig), '1.2.3', other.pubkey),
		[]
	);
	const problems = checkLatest(latest('1.2.3', other.sig), '1.2.3', PUBKEY);
	assert.equal(problems.length, Object.keys(PLATFORMS).length);
	assert.match(
		problems[0],
		/signed with key [0-9a-f]{16}, not the update key [0-9a-f]{16}/
	);
	// One platform built with the wrong secret is enough to fail.
	const mixed = latest();
	mixed.platforms['windows-x86_64-nsis'].signature = other.sig(
		'WireVault_1.2.3_x64-setup.exe',
		'1.2.3'
	);
	assert.deepEqual(
		checkLatest(mixed, '1.2.3', PUBKEY).map((p) => p.split(':')[0]),
		['windows-x86_64-nsis']
	);
	assert.throws(() => checkLatest(latest(), '1.2.3', ''), /pubkey/);
});

test('cli: config writes the file, check exits 1 on problems', () => {
	const dir = mkdtempSync(join(tmpdir(), 'updater-'));
	const file = join(dir, 'updater.json');
	const run = (args, env = {}) =>
		spawnSync('node', [script, ...args], {
			encoding: 'utf8',
			env: { ...process.env, ...env },
		});
	assert.equal(
		run(['config', file], { TAURI_UPDATER_PUBKEY: PUBKEY }).status,
		0
	);
	assert.equal(
		JSON.parse(readFileSync(file, 'utf8')).plugins.updater.pubkey,
		PUBKEY
	);
	const empty = run(['config', join(dir, 'x.json')], {
		TAURI_UPDATER_PUBKEY: '',
	});
	assert.equal(empty.status, 1);
	assert.match(empty.stderr, /pubkey/);

	const good = join(dir, 'latest.json');
	writeFileSync(good, JSON.stringify(latest()));
	const env = { TAURI_UPDATER_PUBKEY: PUBKEY };
	assert.equal(run(['check', good, '1.2.3'], env).status, 0);
	const otherKey = run(['check', good, '1.2.3'], {
		TAURI_UPDATER_PUBKEY: pair().pubkey,
	});
	assert.equal(otherKey.status, 1);
	assert.match(otherKey.stderr, /not the update key/);
	const bad = run(['check', good, '1.2.4'], env);
	assert.equal(bad.status, 1);
	assert.match(bad.stderr, /expected 1\.2\.4/);
	assert.equal(run(['check', good]).status, 1);
});
