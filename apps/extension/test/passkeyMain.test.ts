// @vitest-environment jsdom
import { runInNewContext } from 'node:vm';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import main from '../entrypoints/passkey-main.content';

// The page's world alone: this test stands in for the relay and sees what
// the script posts. jsdom's postMessage('/') posts nothing: a stand-in that
// delivers to this window, as the browser does.
let posted: { id: number; request?: { challenge: string }; abort?: true }[];
beforeAll(() => {
	window.postMessage = ((data: unknown) =>
		void setTimeout(() =>
			window.dispatchEvent(
				new MessageEvent('message', { data, source: window })
			)
		)) as typeof window.postMessage;
	window.addEventListener('message', (ev: MessageEvent) => {
		const d = ev.data as (typeof posted)[number] & { source?: string };
		if (d?.source === 'wirevault-passkey') posted.push(d);
	});
	Object.defineProperty(navigator, 'credentials', {
		configurable: true,
		value: { create: vi.fn(), get: vi.fn() },
	});
	main.main(undefined as never);
});
beforeEach(() => {
	posted = [];
});
afterEach(() => {
	vi.useRealTimers();
});

const get = (publicKey: object) =>
	navigator.credentials.get({
		publicKey: publicKey as PublicKeyCredentialRequestOptions,
	});

test('an ArrayBuffer from another frame (another realm) keeps its bytes', async () => {
	const foreign = runInNewContext(
		'new Uint8Array([1, 2, 3, 4]).buffer'
	) as ArrayBuffer;
	expect(foreign instanceof ArrayBuffer).toBe(false);
	void get({ challenge: foreign }).catch(() => {});
	await vi.waitFor(() => expect(posted).toHaveLength(1));
	expect(posted[0].request?.challenge).toBe('AQIDBA');
	// A view keeps only its own bytes.
	void get({
		challenge: new Uint8Array([9, 1, 2, 3, 4, 9]).subarray(1, 5),
	}).catch(() => {});
	await vi.waitFor(() => expect(posted).toHaveLength(2));
	expect(posted[1].request?.challenge).toBe('AQIDBA');
});

test("the page's timeout (else 5 minutes) gives NotAllowedError and closes the question", async () => {
	vi.useFakeTimers();
	const call = (publicKey: object) => {
		const result = get({ challenge: new Uint8Array(16), ...publicKey });
		// Read at once, so a rejection is never unhandled.
		const name = result.then(
			() => 'answered',
			(e: DOMException) => e.name
		);
		return name;
	};
	const asked = call({ timeout: 2000 });
	await vi.advanceTimersByTimeAsync(1999);
	expect(posted.filter((p) => p.abort)).toEqual([]);
	await vi.advanceTimersByTimeAsync(1);
	expect(await asked).toBe('NotAllowedError');
	// The relay closes its question on the abort (posted on the next tick).
	await vi.advanceTimersByTimeAsync(1);
	expect(posted.at(-1)).toEqual(
		expect.objectContaining({ id: posted[0].id, abort: true })
	);

	posted = [];
	const plain = call({});
	await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
	expect(posted.filter((p) => p.abort)).toEqual([]);
	await vi.advanceTimersByTimeAsync(1);
	expect(await plain).toBe('NotAllowedError');
	await vi.advanceTimersByTimeAsync(1);
	expect(posted.at(-1)).toEqual(expect.objectContaining({ abort: true }));
});
