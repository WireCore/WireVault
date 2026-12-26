// @vitest-environment jsdom
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import relay from '../entrypoints/passkey-relay.content';
import type { Menu, MenuEvents } from '../entrypoints/inline-menu.content';

// The relay in a page: the page's messages, the background's answers and
// the overlay stubbed. jsdom's postMessage('/') posts nothing: a stand-in
// that delivers to this window, as the browser does.
let replies: { id: number; response: unknown }[];
let sent: { type: string; [key: string]: unknown }[];
let answers: Record<string, unknown>;
let events: Partial<MenuEvents>;
const menu = { passkey: vi.fn() };
beforeAll(() => {
	window.postMessage = ((data: unknown) =>
		void setTimeout(() =>
			window.dispatchEvent(
				new MessageEvent('message', { data, source: window })
			)
		)) as typeof window.postMessage;
	window.addEventListener('message', (ev: MessageEvent) => {
		const d = ev.data as { source?: string; id: number; response: unknown };
		if (d?.source === 'wirevault-passkey-reply') replies.push(d);
	});
	Object.defineProperty(window, 'isSecureContext', { value: true });
	relay.main(undefined as never);
});
beforeEach(() => {
	vi.restoreAllMocks();
	menu.passkey.mockReset();
	replies = [];
	sent = [];
	answers = {
		'wirevault:passkey': {
			kind: 'get',
			host: 'bank.example',
			passkeys: [],
		},
	};
	globalThis.wirevaultMenu = (e) => {
		events = e;
		return menu as unknown as Menu;
	};
	fakeBrowser.runtime.sendMessage = (async (message: { type: string }) => {
		sent.push(message);
		return answers[message.type];
	}) as typeof fakeBrowser.runtime.sendMessage;
});

let next = 0;
const page = (data: object) =>
	window.postMessage({ source: 'wirevault-passkey', ...data }, '/');
const request = (extra: object = {}) => ({
	type: 'get',
	rpId: 'bank.example',
	challenge: 'AAECAwQFBgcICQoLDA0ODw',
	allow: [],
	...extra,
});
async function call(extra: object = {}) {
	const id = next++;
	page({ id, request: request(extra) });
	return id;
}
const reply = (id: number) =>
	vi.waitFor(() => {
		const r = replies.find((r) => r.id === id);
		if (!r) throw new Error('no reply yet');
		return r.response;
	});
const types = () => sent.map((m) => m.type);

test("a valid request over the relay's bounds (more than 64 ids, a long name) goes to the browser, not refused", async () => {
	const many = await call({ allow: Array(65).fill('AAAA') });
	expect(await reply(many)).toEqual({ browser: true });
	const id = next++;
	page({
		id,
		request: {
			type: 'create',
			rpId: 'bank.example',
			challenge: 'AAECAwQFBgcICQoLDA0ODw',
			user: { id: 'AQIDBA', name: 'n'.repeat(257), displayName: 'N' },
			algs: [-7],
			exclude: [],
		},
	});
	expect(await reply(id)).toEqual({ browser: true });
	expect(sent).toEqual([]);
});

test('an abort closes the question, tells the background (no save after it) and frees the frame for the next call', async () => {
	const id = await call();
	await vi.waitFor(() =>
		expect(menu.passkey).toHaveBeenCalledWith(
			expect.objectContaining({ kind: 'get' })
		)
	);
	page({ id, abort: true });
	await vi.waitFor(() => expect(menu.passkey).toHaveBeenLastCalledWith(null));
	expect(types()).toContain('wirevault:passkey-abort');
	expect(await reply(id)).toEqual({ browser: true });

	// Aborted after the click, while the background saves: it hears of it.
	let finish!: (done: unknown) => void;
	fakeBrowser.runtime.sendMessage = (async (message: { type: string }) => {
		sent.push(message);
		if (message.type === 'wirevault:passkey-confirm')
			return new Promise<unknown>((done) => (finish = done));
		return answers[message.type];
	}) as typeof fakeBrowser.runtime.sendMessage;
	sent = [];
	const second = await call();
	await vi.waitFor(() => expect(menu.passkey).toHaveBeenCalledTimes(3));
	events.passkey!('cred');
	await vi.waitFor(() =>
		expect(types()).toContain('wirevault:passkey-confirm')
	);
	page({ id: second, abort: true });
	await vi.waitFor(() =>
		expect(types().at(-1)).toBe('wirevault:passkey-abort')
	);
	finish({ error: 'NotAllowedError' });
	expect(await reply(second)).toEqual({ error: 'NotAllowedError' });
	expect(menu.passkey).toHaveBeenLastCalledWith(null);
});

test('the whole frame chain: a frame of another origin anywhere above sends the call to the browser', async () => {
	const own = { location: { origin: location.origin } };
	const foreign = {
		location: {
			get origin(): string {
				throw new DOMException('cross-origin', 'SecurityError');
			},
		},
	};
	// This frame in a frame of `middle` in a page of this origin.
	const chain = (middle: object, topFrame: object = own) => {
		const top = { ...topFrame } as { parent?: object };
		top.parent = top;
		const parent = { ...middle, parent: top };
		vi.spyOn(window, 'parent', 'get').mockReturnValue(
			parent as unknown as Window
		);
		vi.spyOn(window, 'top', 'get').mockReturnValue(
			top as unknown as Window
		);
	};

	chain(foreign);
	expect(await reply(await call())).toEqual({ browser: true });
	chain({ location: { origin: 'https://ads.test' } });
	expect(await reply(await call())).toEqual({ browser: true });
	// Only the page on top is foreign: the frames below are of this origin.
	chain(own, { location: { origin: 'https://ads.test' } });
	expect(await reply(await call())).toEqual({ browser: true });
	expect(sent).toEqual([]);

	// All of this origin: WireVault asks.
	chain(own);
	const asked = await call();
	await vi.waitFor(() => expect(types()).toEqual(['wirevault:passkey']));
	page({ id: asked, abort: true });
	expect(await reply(asked)).toEqual({ browser: true });
});
