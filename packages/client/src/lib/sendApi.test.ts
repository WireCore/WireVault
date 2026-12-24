import { readFileSync } from 'node:fs';
import { Blob as NodeBlob } from 'node:buffer';
import { resolve } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createCryptoApi } from '../crypto/cryptoApi';
import { createInProcessBackend } from '../crypto/inProcess';
import { sealStream, sealedSize } from './attachmentApi';
import {
	fromB64url,
	joinText,
	openMeta,
	openPublicSend,
	publicKeyHash,
	sealMeta,
	shareLink,
	submitToRequest,
	takeFragmentKey,
	toB64url,
	type SendInfo,
} from './sendApi';
import { toB64 } from './vaultApi';

const wasm = readFileSync(
	resolve(import.meta.dirname, '../../../core-wasm/pkg/core_bg.wasm')
);
const api = createCryptoApi(createInProcessBackend(wasm));
const ID = '1b4e28ba-2fa1-4d2b-883f-0016d3cca427';
// The lowest bounds keep Argon2 quick here.
const KDF = { m: 19456, t: 2, p: 1 };
const utf8 = new TextEncoder();

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});
const gone = () => json({ code: 'SN-GONE' }, 404);

test('the fragment key leaves the address bar and the history at once', () => {
	const key = new Uint8Array(32).fill(9);
	history.pushState(null, '', `/s/${ID}?a=1#${toB64url(key)}`);
	const length = history.length;
	expect(takeFragmentKey()).toEqual(key);
	expect(location.hash).toBe('');
	expect(location.href).toBe(`${location.origin}/s/${ID}?a=1`);
	// Replaced, not a new entry: going back never shows the fragment.
	expect(history.length).toBe(length);

	for (const bad of ['', '#abc', `#${toB64url(new Uint8Array(31))}`, '#!!']) {
		history.replaceState(null, '', `/s/${ID}${bad}`);
		expect(takeFragmentKey()).toBeNull();
		expect(location.hash).toBe('');
	}
});

test('links carry the key in the fragment at the server’s origin', () => {
	const key = Uint8Array.from({ length: 32 }, (_, i) => 250 + (i % 6));
	const link = shareLink('s', ID, key);
	expect(link).toBe(`${location.origin}/s/${ID}#${toB64url(key)}`);
	expect(link.split('#')[1]).not.toMatch(/[+/=]/);
	expect(fromB64url(link.split('#')[1])).toEqual(key);
});

// A password Send as `createSend` makes it, then opened through the public
// routes (a stub server that checks the proof as the real one does).
async function passwordSend(text: string, password: string) {
	const linkKey = await api.newSendLinkKey();
	const salt = new Uint8Array(16).fill(3);
	const pw = await api.sendPasswordKey(password, salt, KDF.m, KDF.t, KDF.p);
	const proof = toB64(await api.sendProof(linkKey, pw));
	const key = await api.sendKey(linkKey, pw);
	const meta = await sealMeta(api, key, ID, { title: 'Hello' });
	const source = new NodeBlob([text]) as unknown as Blob;
	const sealed = await sealStream(
		api,
		key,
		ID,
		source.stream(),
		source.size,
		undefined,
		'send'
	);
	const info: SendInfo = {
		kind: 'text',
		size: sealed.size,
		password: true,
		kdfSalt: toB64(salt),
		kdfParams: KDF,
		expiresAt: new Date().toISOString(),
	};
	const calls: { url: string; init?: RequestInit }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			if (url.endsWith('/open')) {
				const sent = JSON.parse(init?.body as string) as {
					proof?: string;
				};
				return sent.proof === proof
					? json({
							kind: 'text',
							size: sealed.size,
							meta,
							sender: 'a@example.test',
							token: 'tok',
						})
					: gone();
			}
			if (url.includes('/content?token=tok'))
				return new Response(await sealed.arrayBuffer());
			return gone();
		})
	);
	return { linkKey, info, calls };
}

test('a password Send opens with the right password only; the proof goes, the key never does', async () => {
	const { linkKey, info, calls } = await passwordSend('geheim ✓', 'pw-1');
	await expect(
		openPublicSend(api, ID, linkKey, info, 'wrong')
	).rejects.toMatchObject({ code: 'SN-GONE', status: 404 });
	// Refused at `open`: no download was tried.
	expect(calls.map((c) => c.url)).toEqual([`/api/v1/public/send/${ID}/open`]);

	const opened = await openPublicSend(api, ID, linkKey, info, 'pw-1');
	expect(joinText(opened.parts)).toBe('geheim ✓');
	expect(opened.meta.title).toBe('Hello');
	expect(opened.sender).toBe('a@example.test');
	for (const c of calls) {
		expect(c.init?.credentials).toBe('omit');
		expect(c.init?.referrerPolicy).toBe('no-referrer');
		const sent = c.url + ((c.init?.body as string | undefined) ?? '');
		expect(sent).not.toContain(toB64url(linkKey));
		expect(sent).not.toContain(toB64(linkKey));
	}
});

test('parameters outside the bounds are refused before Argon2', async () => {
	const { linkKey, info, calls } = await passwordSend('x', 'pw');
	await expect(
		openPublicSend(
			api,
			ID,
			linkKey,
			{ ...info, kdfParams: { m: 4_000_000, t: 3, p: 1 } },
			'pw'
		)
	).rejects.toThrow();
	expect(calls).toEqual([]);
});

test('a submission is sealed to the request key with its exact length, and only that key opens it', async () => {
	const pair = await api.newKeyPair();
	const content = Uint8Array.from({ length: 1024 * 1024 + 17 }, (_, i) => i);
	let put: { url: string; init: RequestInit } | undefined;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit) => {
			put = { url, init };
			return json({ id: 'x', size: 1, createdAt: '' }, 201);
		})
	);
	await submitToRequest(
		api,
		ID,
		pair.publicKey,
		new NodeBlob([content]) as unknown as Blob,
		{ kind: 'file', name: 'a.bin', type: 'application/x-test' }
	);
	expect(put!.url).toMatch(
		new RegExp(`^/api/v1/public/request/${ID}/submissions/[0-9a-f-]{36}$`)
	);
	expect(put!.init.method).toBe('PUT');
	expect(put!.init.credentials).toBe('omit');
	const body = put!.init.body as Blob;
	expect(body.size).toBe(sealedSize(content.length));
	const headers = put!.init.headers as Record<string, string>;

	// The requester's side.
	const key = await api.unwrapSubmissionKey(
		pair.handle,
		headers['x-wirevault-submission-key'],
		ID
	);
	expect(
		await openMeta(api, key, headers['x-wirevault-submission-meta'], ID)
	).toEqual({
		kind: 'file',
		name: 'a.bin',
		type: 'application/x-test',
		title: undefined,
	});
	const other = await api.newKeyPair();
	await expect(
		api.unwrapSubmissionKey(
			other.handle,
			headers['x-wirevault-submission-key'],
			ID
		)
	).rejects.toThrow();
	const sealed = new Uint8Array(await body.arrayBuffer());
	const reader = await api.fileReaderOpen(key, 'send', ID);
	const first = await api.fileReaderPush(reader, sealed.slice(0, 1048616));
	const rest = await api.fileReaderPush(reader, sealed.slice(1048616));
	await api.fileStreamFinish(reader);
	expect([...first, ...rest]).toEqual([...content]);
});

test('a hostile file name in the metadata opens made safe', async () => {
	const key = await api.sendKey(await api.newSendLinkKey());
	const meta = await sealMeta(api, key, ID, {
		kind: 'file',
		name: '../rechnung\u202Efdp.exe\u200B',
	});
	expect((await openMeta(api, key, meta, ID)).name).toBe('rechnungfdp.exe');
});

test('the public key hash is base64 SHA-256', async () => {
	expect(await publicKeyHash(utf8.encode('abc'))).toBe(
		'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0='
	);
});
