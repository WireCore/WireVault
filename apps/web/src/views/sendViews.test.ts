import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import type { CryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { ApiError } from '@wirevault/client/lib/errors';
import { de, en } from '../locales';
import dePublic from '../send/de.json';
import enPublic from '../send/en.json';

const sendApi = vi.hoisted(() => ({
	sendInfo: vi.fn(),
	openPublicSend: vi.fn(),
	requestInfo: vi.fn(),
	publicKeyHash: vi.fn(),
	submitToRequest: vi.fn(),
}));
vi.mock('@wirevault/client/lib/sendApi', async (original) => ({
	...(await original<object>()),
	...sendApi,
}));

import LinkDialog from '../components/send/LinkDialog.vue';
import RequestPublicView from './RequestPublicView.vue';
import SendPublicView from './SendPublicView.vue';

let KEY = new Uint8Array(32).fill(5);
const crypto = {} as CryptoApi;
const INFO = {
	kind: 'text',
	size: 45,
	password: true,
	kdfSalt: 'c2FsdHNhbHRzYWx0c2FsdA==',
	kdfParams: { m: 65536, t: 3, p: 1 },
	expiresAt: '2027-01-01T00:00:00Z',
};
const gone = () => new ApiError('SN-GONE', 404);

beforeEach(() => {
	vi.resetAllMocks();
	KEY = new Uint8Array(32).fill(5);
});

const send = (linkKey: Uint8Array | null = KEY) =>
	mount(SendPublicView, { props: { id: 's1', linkKey, crypto } });

test('without a key in the link nothing is asked of the server', async () => {
	const w = send(null);
	await flushPromises();
	expect(w.get('[data-testid="send-error"]').text()).toBe(enPublic.invalid);
	expect(sendApi.sendInfo).not.toHaveBeenCalled();
});

test('every SN-GONE reads the same neutral text', async () => {
	sendApi.sendInfo.mockRejectedValue(gone());
	const w = send();
	await flushPromises();
	expect(w.get('[data-testid="send-error"]').text()).toBe(enPublic.gone);
	expect(w.find('[data-testid="send-open"]').exists()).toBe(false);
});

test('opening waits for the click and warns that it counts; a wrong password keeps the form', async () => {
	sendApi.sendInfo.mockResolvedValue(INFO);
	const w = send();
	await flushPromises();
	expect(sendApi.openPublicSend).not.toHaveBeenCalled();
	expect(w.get('[data-testid="send-warning"]').text()).toBe(
		enPublic.openWarning
	);
	expect(w.get('[data-testid="send-info"]').text()).toContain('5 byte');

	sendApi.openPublicSend.mockRejectedValueOnce(gone());
	await w.get('input[type="password"]').setValue('wrong');
	await w.get('form').trigger('submit');
	await flushPromises();
	expect(sendApi.openPublicSend).toHaveBeenCalledWith(
		crypto,
		's1',
		KEY,
		INFO,
		'wrong',
		expect.any(Function)
	);
	expect(w.get('[data-testid="send-error"]').text()).toBe(enPublic.gone);
	expect(w.find('[data-testid="send-open"]').exists()).toBe(true);

	sendApi.openPublicSend.mockResolvedValueOnce({
		kind: 'text',
		sender: null,
		meta: { title: 'Note' },
		parts: [new TextEncoder().encode('Hallo')],
	});
	await w.get('input[type="password"]').setValue('right');
	await w.get('form').trigger('submit');
	await flushPromises();
	expect(w.get('[data-testid="send-text"]').text()).toBe('Hallo');
	// Spent: the page's copy of the link key is zeroed.
	expect(KEY.every((b) => b === 0)).toBe(true);
	expect(w.get('[data-testid="send-title"]').text()).toBe('Note');
	expect(w.find('[data-testid="send-error"]').exists()).toBe(false);
});

test('a file is offered as a download of an opaque type, never shown', async () => {
	sendApi.sendInfo.mockResolvedValue({
		...INFO,
		kind: 'file',
		password: false,
	});
	const created: Blob[] = [];
	URL.createObjectURL = vi.fn((blob: Blob) => {
		created.push(blob);
		return 'blob:x';
	});
	const revoke = vi.fn();
	URL.revokeObjectURL = revoke;
	sendApi.openPublicSend.mockResolvedValue({
		kind: 'file',
		sender: 'a@example.test',
		meta: { name: 'bild.svg', type: 'image/svg+xml' },
		parts: [new Uint8Array([60, 115])],
	});
	const w = send();
	await flushPromises();
	await w.get('form').trigger('submit');
	await flushPromises();
	const link = w.get('[data-testid="send-download"]');
	expect(link.attributes('download')).toBe('bild.svg');
	expect(created[0].type).toBe('application/octet-stream');
	expect(w.find('[data-testid="send-text"]').exists()).toBe(false);
	expect(w.get('[data-testid="send-sender"]').text()).toContain(
		'a@example.test'
	);
	w.unmount();
	expect(revoke).toHaveBeenCalledWith('blob:x');
});

test('a request link whose key does not match the request is refused before anything is sealed', async () => {
	sendApi.requestInfo.mockResolvedValue({
		publicKeyHash: 'abc',
		expiresAt: '2027-01-01T00:00:00Z',
		remaining: 1,
		maxFileBytes: 100,
	});
	sendApi.publicKeyHash.mockResolvedValue('other');
	const w = mount(RequestPublicView, {
		props: { id: 'r1', publicKey: KEY, crypto },
	});
	await flushPromises();
	expect(w.get('[data-testid="request-error"]').text()).toBe(
		enPublic.invalid
	);
	expect(w.find('form').exists()).toBe(false);
});

test('a submission says done, or the neutral text when the request is gone', async () => {
	sendApi.requestInfo.mockResolvedValue({
		publicKeyHash: 'abc',
		expiresAt: '2027-01-01T00:00:00Z',
		remaining: 1,
		maxFileBytes: 100,
	});
	sendApi.publicKeyHash.mockResolvedValue('abc');
	const w = mount(RequestPublicView, {
		props: { id: 'r1', publicKey: KEY, crypto },
	});
	await flushPromises();
	await w.get('textarea').setValue('Hallo');
	sendApi.submitToRequest.mockRejectedValueOnce(gone());
	await w.get('form').trigger('submit');
	await flushPromises();
	expect(w.get('[data-testid="request-error"]').text()).toBe(enPublic.gone);
	expect(w.find('form').exists()).toBe(false);
});

test('the new link is shown once; only Done drops it', async () => {
	const w = mount(LinkDialog, {
		props: {
			link: 'https://v.example/s/x#k',
			'onUpdate:link': (v: string) => w.setProps({ link: v }),
		},
		attachTo: document.body,
		global: {
			plugins: [
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	await flushPromises();
	expect(
		document.querySelector('[data-testid="send-link"]')?.textContent
	).toBe('https://v.example/s/x#k');
	// Escape does not drop the only copy of the link, nor is there a close
	// button: only Done.
	document
		.querySelector('[data-testid="send-link"]')!
		.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
		);
	await flushPromises();
	expect(w.props('link')).toBe('https://v.example/s/x#k');
	// Done, copy link and the copy button of the box; no close button.
	expect(document.querySelectorAll('[role="dialog"] button').length).toBe(3);
	(
		document.querySelector('[data-testid="send-link-done"]') as HTMLElement
	).click();
	await flushPromises();
	expect(w.props('link')).toBe('');
	expect(
		document.querySelector('[data-testid="send-link"]')?.textContent ?? ''
	).toBe('');
	w.unmount();
});

test('the gone page has the card heading and keeps the one neutral text', async () => {
	sendApi.sendInfo.mockRejectedValue(gone());
	const w = send();
	await flushPromises();
	expect(w.get('h1').text()).toBe(enPublic.goneTitle);
	expect(w.text()).toContain(enPublic.goneHint);
	expect(w.get('[data-testid="send-error"]').text()).toBe(enPublic.gone);
});

test('the open page shows kind, size and date in one line and the password field says where it comes from', async () => {
	sendApi.sendInfo.mockResolvedValue(INFO);
	const w = send();
	await flushPromises();
	expect(w.get('[data-testid="send-info"]').text()).toMatch(
		/^Text, 5 byte, available until /
	);
	expect(w.get('input[type="password"]').attributes('placeholder')).toBe(
		enPublic.passwordPlaceholder
	);
});

test('the link dialog lists what the link was made with', async () => {
	const w = mount(LinkDialog, {
		props: {
			link: 'https://v.example/s/x#k',
			details: [{ label: 'Title', value: 'VPN' }],
		},
		attachTo: document.body,
		global: {
			plugins: [
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	await flushPromises();
	expect(document.querySelector('dl')?.textContent).toContain('VPN');
	w.unmount();
});

test('a denied clipboard says so instead of failing silently', async () => {
	Object.assign(navigator, {
		clipboard: {
			writeText: vi.fn().mockRejectedValue(new Error('denied')),
		},
	});
	const w = mount(LinkDialog, {
		props: { link: 'https://v.example/s/x#k' },
		attachTo: document.body,
		global: {
			plugins: [
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	await flushPromises();
	(
		document.querySelector('[data-testid="send-link-copy"]') as HTMLElement
	).click();
	await flushPromises();
	expect(
		[...document.querySelectorAll('[role="status"]')].map(
			(e) => e.textContent
		)
	).toContain(en.send.copyFailed);
	w.unmount();
});

test('the public page has every text in German and English', () => {
	expect(Object.keys(dePublic).sort()).toEqual(Object.keys(enPublic).sort());
	expect(Object.keys(en.send).sort()).toEqual(Object.keys(de.send).sort());
});
