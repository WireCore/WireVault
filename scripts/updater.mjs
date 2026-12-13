// Release-time guards of the desktop updater (release.yml, docs/releasing.md):
// `config <file>` writes the `tauri build --config` JSON with the public key
// from TAURI_UPDATER_PUBKEY, `check <latest.json> <version>` checks the
// release's manifest (against the same TAURI_UPDATER_PUBKEY) before it is
// published. Both exit 1 rather than ship an
// updater that is silently off or offers the wrong file.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ENDPOINT =
	'https://github.com/WireCore/WireVault/releases/latest/download/latest.json';

// Every installer the release builds, by the key the plugin looks up first
// (`{os}-{arch}-{installer}`), plus the `{os}-{arch}` fallback. What the
// signed file name must end in: a .deb install must never get the AppImage.
export const PLATFORMS = {
	'linux-x86_64': '.AppImage',
	'linux-x86_64-appimage': '.AppImage',
	'linux-x86_64-deb': '.deb',
	'linux-x86_64-rpm': '.rpm',
	'windows-x86_64': '-setup.exe',
	'windows-x86_64-nsis': '-setup.exe',
	'darwin-x86_64': '.app.tar.gz',
	'darwin-aarch64': '.app.tar.gz',
	'darwin-x86_64-app': '.app.tar.gz',
	'darwin-aarch64-app': '.app.tar.gz',
};

const text = (base64) => Buffer.from(base64, 'base64').toString('utf8');

// `tauri signer generate` writes base64 of "untrusted comment: minisign
// public key: <id>\n<base64 of 'Ed', 8-byte id, 32-byte key>".
function checkPublicKey(pubkey) {
	const [comment, key] = text(pubkey ?? '').split('\n');
	if (
		!comment?.startsWith('untrusted comment: minisign public key') ||
		Buffer.from(key ?? '', 'base64').length !== 42
	)
		throw new Error(
			'updater: pubkey is empty or not a `tauri signer` public key'
		);
}

// minisign's key id: bytes 2 to 10 of a key or signature line ("Ed" or
// "ED", the 8-byte id, then the key or signature).
const keyId = (line) =>
	Buffer.from(line ?? '', 'base64')
		.subarray(2, 10)
		.toString('hex');

export function publicKeyId(pubkey) {
	checkPublicKey(pubkey);
	return keyId(text(pubkey).split('\n')[1]);
}

export function checkConfig(config) {
	const updater = config?.plugins?.updater;
	checkPublicKey(updater?.pubkey);
	const endpoints = updater.endpoints;
	if (
		!Array.isArray(endpoints) ||
		endpoints.length === 0 ||
		!endpoints.every((e) => URL.parse(e)?.protocol === 'https:')
	)
		throw new Error('updater: endpoints must be https URLs');
	if (config.bundle?.createUpdaterArtifacts !== true)
		throw new Error('updater: bundle.createUpdaterArtifacts is not true');
	return config;
}

export function updaterConfig(pubkey) {
	return checkConfig({
		bundle: { createUpdaterArtifacts: true },
		plugins: {
			updater: {
				pubkey: pubkey?.trim(),
				endpoints: [ENDPOINT],
				// tauri build (CLI 2.13) signs `version:X.Y.Z` into every .sig.
				requireSignedVersion: true,
				windows: { installMode: 'passive' },
			},
		},
	});
}

// The fields of a minisign signature's trusted comment
// ("timestamp:…\tfile:…\tversion:…").
export function signedFields(signature) {
	const line = text(signature)
		.split('\n')
		.find((l) => l.startsWith('trusted comment: '));
	return Object.fromEntries(
		(line ?? '')
			.slice('trusted comment: '.length)
			.split('\t')
			.map((field) => {
				const colon = field.indexOf(':');
				return [field.slice(0, colon), field.slice(colon + 1)];
			})
	);
}

// Returns the problems of `latest` for `version`; empty means good. Every
// signature must come from the key pair of `pubkey` (the app's update key):
// a signing secret from another pair would ship an app that never updates.
export function checkLatest(latest, version, pubkey) {
	const id = publicKeyId(pubkey?.trim());
	const problems = [];
	if (latest?.version !== version)
		problems.push(`version is ${latest?.version}, expected ${version}`);
	const platforms = new Map(Object.entries(latest?.platforms ?? {}));
	for (const [key, suffix] of Object.entries(PLATFORMS)) {
		const entry = platforms.get(key);
		if (!entry) {
			problems.push(`${key}: missing`);
			continue;
		}
		if (URL.parse(entry.url)?.protocol !== 'https:')
			problems.push(`${key}: url is not https`);
		const signedId = keyId(text(entry.signature ?? '').split('\n')[1]);
		if (signedId !== id)
			problems.push(
				`${key}: signed with key ${signedId}, not the update key ${id}`
			);
		const signed = signedFields(entry.signature ?? '');
		if (signed.version !== version)
			problems.push(`${key}: signed for version ${signed.version}`);
		if (!signed.file?.endsWith(suffix))
			problems.push(
				`${key}: signed file ${signed.file} is not ${suffix}`
			);
	}
	return problems;
}

function main([cmd, file, version]) {
	if (cmd === 'config' && file) {
		const config = updaterConfig(process.env.TAURI_UPDATER_PUBKEY);
		writeFileSync(file, JSON.stringify(config, null, '\t') + '\n');
	} else if (cmd === 'check' && file && version) {
		const problems = checkLatest(
			JSON.parse(readFileSync(file, 'utf8')),
			version,
			process.env.TAURI_UPDATER_PUBKEY
		);
		if (problems.length) throw new Error(problems.join('\n'));
		console.log(`${file}: good for ${version}`);
	} else {
		throw new Error(
			'usage: updater.mjs config <file> | check <latest.json> <version>'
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
