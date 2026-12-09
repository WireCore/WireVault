import {
	aadItemBlob,
	unsafeDeriveKey,
	unsafeGenerateKeyPair,
	importSshKey,
	unsafeOpen,
	seal,
	unsafeUnwrapKey,
	wrapKey,
} from '@wirevault/core-wasm';
import sshFixture from '../../../crates/core/tests/fixtures/ssh/openssh_ed25519?raw';

export type SelftestResult = {
	ok: boolean;
	error?: string;
	kdfMs: number;
	sealOpenMs: number;
	wrapUnwrapMs: number;
	sshImportMs: number;
	userAgent: string;
};

// SHA256 fingerprint of the fixture, from `ssh-keygen -l`.
const FIXTURE_FINGERPRINT =
	'SHA256:xmxrzpJvmVTpgM5VBPf4hrA8rEVGSSSbO2VLQpAZ/OU';

function same(a: Uint8Array, b: Uint8Array) {
	return a.length === b.length && a.every((v, i) => v === b.at(i));
}

function timed<T>(fn: () => T): [T, number] {
	const start = performance.now();
	const value = fn();
	return [value, performance.now() - start];
}

/// Runs every core function once with the default parameters and checks the
/// results. Called inside the worker, after the wasm is loaded.
export function selftest(): SelftestResult {
	const result: SelftestResult = {
		ok: false,
		kdfMs: 0,
		sealOpenMs: 0,
		wrapUnwrapMs: 0,
		sshImportMs: 0,
		userAgent: navigator.userAgent,
	};
	try {
		const salt = new Uint8Array(16).fill(7);
		const [key, kdfMs] = timed(() =>
			unsafeDeriveKey('correct horse battery staple', salt, 65536, 3, 1)
		);
		result.kdfMs = kdfMs;
		if (key.length !== 32) throw new Error('derive key: wrong length');

		const aad = aadItemBlob('item-1', 1, 1);
		const plaintext = new Uint8Array(64 * 1024).fill(42);
		const [opened, sealOpenMs] = timed(() =>
			unsafeOpen(key, seal(key, plaintext, aad), aad)
		);
		result.sealOpenMs = sealOpenMs;
		if (!same(opened, plaintext)) throw new Error('seal/open: mismatch');

		const pair = unsafeGenerateKeyPair();
		const [unwrapped, wrapUnwrapMs] = timed(() =>
			unsafeUnwrapKey(
				wrapKey(key, pair.publicKey, aad),
				pair.privateKey,
				aad
			)
		);
		result.wrapUnwrapMs = wrapUnwrapMs;
		if (!same(unwrapped, key)) throw new Error('wrap/unwrap: mismatch');

		const [ssh, sshImportMs] = timed(() =>
			importSshKey(new TextEncoder().encode(sshFixture))
		);
		result.sshImportMs = sshImportMs;
		if (ssh.fingerprintSha256 !== FIXTURE_FINGERPRINT)
			throw new Error('ssh import: wrong fingerprint');

		result.ok = true;
	} catch (error) {
		result.error = error instanceof Error ? error.message : String(error);
	}
	return result;
}
