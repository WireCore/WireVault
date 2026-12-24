import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SendDto } from '@wirevault/client/lib/sendApi';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The proof is the server's business; here every call simply runs.
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => ({
		withProof: <T>(action: () => Promise<T>) => action(),
	}),
}));

import {
	cryptoApi,
	setCryptoBackend,
} from '@wirevault/client/crypto/cryptoApi';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { openStream } from '@wirevault/client/lib/attachmentApi';
import { setFetch, setTransport } from '@wirevault/client/lib/http';
import { fromB64url } from '@wirevault/client/lib/sendApi';
import { useSendsStore } from '@wirevault/client/stores/sends';
import { setLocale } from '../i18n';
import { BytesBlob, blobTakesNoBytes } from './bytesBlob';
import {
	activeSends,
	linkSummary,
	parseViews,
	requestLine,
	sendLine,
	viewsText,
	waitingSubmissions,
} from './sends';

setCryptoBackend(() =>
	createInProcessBackend(
		readFileSync(
			resolve(
				import.meta.dirname,
				'../../../../packages/core-wasm/pkg/core_bg.wasm'
			)
		)
	)
);

const send = (extra: Partial<SendDto> = {}): SendDto => ({
	id: 's1',
	kind: 'text',
	size: 10,
	meta: '',
	ownerMeta: null,
	password: false,
	expiresAt: '2026-12-29T12:00:00Z',
	maxViews: null,
	views: 0,
	hideSender: false,
	createdAt: '2026-12-22T12:00:00Z',
	...extra,
});
const NOW = Date.parse('2026-12-24T12:00:00Z');

describe('BytesBlob (React Native has no Blob of bytes)', () => {
	it('holds text and bytes, reads them whole and streams the parts', async () => {
		const blob = new BytesBlob(['ab', new Uint8Array([99, 100])], {
			type: 'text/plain',
		});
		expect(blob.size).toBe(4);
		expect(blob.type).toBe('text/plain');
		expect(await blob.text()).toBe('abcd');
		expect(new Uint8Array(await blob.arrayBuffer())).toEqual(
			new Uint8Array([97, 98, 99, 100])
		);
		const chunks: number[] = [];
		const reader = blob.stream().getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value.length);
		}
		expect(chunks).toEqual([2, 2]);
		expect(await new BytesBlob([blob, 'e']).text()).toBe('abcde');
		expect(await blob.slice(1, 3).text()).toBe('bc');
		expect(() => new BytesBlob([{}])).toThrow(TypeError);
	});

	it('is only needed where Blob takes no bytes', () => {
		// Node's Blob does; Hermes' throws (docs/spikes/mobile.md).
		expect(blobTakesNoBytes()).toBe(false);
	});
});

describe('a Send through the client store on the phone', () => {
	const realBlob = globalThis.Blob;
	afterEach(() => {
		globalThis.Blob = realBlob;
		delete (globalThis as { location?: unknown }).location;
		setFetch(undefined);
	});

	it('seals a text into a BytesBlob, uploads it, and the link opens it again', async () => {
		// As polyfills.ts sets them under Hermes.
		globalThis.Blob = BytesBlob as unknown as typeof Blob;
		(globalThis as { location?: unknown }).location = {
			href: 'wirevault://app/',
		};
		let put: { headers: Record<string, string>; body: BytesBlob } | null =
			null;
		setTransport('https://vault.example', {
			kind: 'bearer',
			token: () => 'token',
		});
		setFetch(async (_url, init) => {
			put = {
				headers: init!.headers as Record<string, string>,
				body: init!.body as unknown as BytesBlob,
			};
			return new Response(JSON.stringify(send({ id: 'x' })));
		});
		setActivePinia(createPinia());

		const link = await useSendsStore().createSend({
			title: '',
			text: 'hafenkontor-gast\nMoos-Anker-Fjord-28',
			expiresAt: new Date(NOW + 7 * 86_400_000),
			maxViews: 3,
			hideSender: false,
		});

		const url = new URL(link);
		expect(url.origin).toBe('https://vault.example');
		const id = url.pathname.split('/')[2];
		expect(url.pathname).toBe(`/s/${id}`);
		expect(put!.body).toBeInstanceOf(BytesBlob);
		expect(put!.headers['x-wirevault-send-kind']).toBe('text');
		expect(put!.headers['x-wirevault-send-max-views']).toBe('3');
		const key = await cryptoApi.sendKey(fromB64url(url.hash.slice(1)));
		const parts = await openStream(
			cryptoApi,
			key,
			id,
			put!.body.stream(),
			undefined,
			'send'
		);
		expect(
			new TextDecoder().decode(await new BytesBlob(parts).bytes())
		).toBe('hafenkontor-gast\nMoos-Anker-Fjord-28');
	});
});

describe('M-Sends and M-Send-Link texts', () => {
	it('lists only Sends that can still be opened, newest first', () => {
		const list = activeSends(
			[
				send({ id: 'old', createdAt: '2026-12-20T00:00:00Z' }),
				send({ id: 'expired', expiresAt: '2026-12-23T00:00:00Z' }),
				send({ id: 'used', maxViews: 2, views: 2 }),
				send({ id: 'new', createdAt: '2026-12-23T00:00:00Z' }),
			],
			NOW
		);
		expect(list.map((s) => s.id)).toEqual(['new', 'old']);
	});

	it('words a Send, a request and a new link as the boards', () => {
		setLocale('de');
		expect(sendLine(send({ password: true }), 'de')).toBe(
			'bis 29.12., mit Passwort'
		);
		expect(viewsText(send({ maxViews: 5, views: 1 }))).toBe('1 von 5');
		expect(viewsText(send({ views: 8 }))).toBe('8 Abrufe');
		expect(viewsText(send({ views: 1 }))).toBe('1 Abruf');
		const request = {
			id: 'r',
			vaultId: 'v',
			privateKey: '',
			ownerMeta: null,
			expiresAt: '2026-12-29T12:00:00Z',
			maxSubmissions: 3,
			submissions: 1,
			pending: 2,
			createdAt: '2026-12-22T12:00:00Z',
		};
		expect(requestLine(request, 'de')).toBe(
			'bis 29.12., 1 von 3 eingereicht'
		);
		expect(waitingSubmissions([request, { ...request, pending: 0 }])).toBe(
			2
		);
		expect(
			linkSummary(
				{
					expiresAt: new Date('2026-12-30T12:00:00Z'),
					maxViews: 3,
					password: true,
				},
				'de'
			)
		).toBe('Bis 30.12.2026, höchstens 3 Abrufe, mit Passwort');
		expect(
			linkSummary(
				{
					expiresAt: new Date('2026-12-30T12:00:00Z'),
					maxViews: 0,
					password: false,
				},
				'de'
			)
		).toBe('Bis 30.12.2026');
	});

	it('takes "Höchstens Abrufe" empty or as a whole number from 1 to 1000', () => {
		expect(parseViews('')).toBe(0);
		expect(parseViews(' 3 ')).toBe(3);
		expect(parseViews('1000')).toBe(1000);
		for (const bad of ['0', '1001', '2.5', 'drei', '-1'])
			expect(parseViews(bad)).toBeNull();
	});
});
