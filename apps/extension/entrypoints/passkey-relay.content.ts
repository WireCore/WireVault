import type { PasskeyAsk, PasskeyDone } from '@@/utils/passkeys';
import { readRequest, type PageAnswer } from '@@/utils/webauthn';
import type { Menu } from './inline-menu.content';

const BROWSER: PageAnswer = { browser: true };
const REFUSED: PageAnswer = { error: 'NotAllowedError' };

type Choice = { pick: string } | 'browser' | 'off';

// The extension's world beside passkey-main.content.ts: forwards the page's
// typed `create`/`get` requests (readRequest: nothing else, bounded sizes)
// to the background, which takes the origin from the browser, asks the user
// in the overlay (its click gate) and answers. No answer, an error or a
// declined question: the browser's own implementation.
export default defineContentScript({
	registration: 'runtime',
	main() {
		// WebAuthn exists only in secure contexts.
		if (!window.isSecureContext) return;
		const send = <T>(message: object) =>
			browser.runtime
				.sendMessage(message)
				.then((reply) => reply as T | undefined)
				.catch(() => undefined);

		// The page's call in progress (one at a time) and the user's answer
		// to its question, once shown.
		type Call = {
			id: number;
			aborted?: boolean;
			choose?: (c: Choice) => void;
		};
		let current: Call | undefined;

		let menu: Promise<Menu | undefined> | undefined;
		const loadMenu = () =>
			(menu ??= send({ type: 'wirevault:menu' }).then(() => {
				// A page element of that name (DOM clobbering) is none.
				const shown =
					typeof globalThis.wirevaultMenu === 'function'
						? globalThis.wirevaultMenu({
								passkey: (id) =>
									current?.choose?.({ pick: id }),
								passkeyOff: () => current?.choose?.('off'),
								passkeyBrowser: () =>
									current?.choose?.('browser'),
							})
						: undefined;
				// Not injected (the frame navigated): next time again.
				if (!shown) menu = undefined;
				return shown;
			}));

		async function run(call: Call, request: object): Promise<PageAnswer> {
			const asked = await send<PasskeyAsk | PageAnswer>({
				type: 'wirevault:passkey',
				request,
			});
			if (!asked || !('kind' in asked)) return asked ?? BROWSER;
			const shown = await loadMenu();
			if (!shown) return BROWSER;
			let question: PasskeyAsk = asked;
			try {
				for (;;) {
					const choice = call.aborted
						? 'browser'
						: await new Promise<Choice>((choose) => {
								call.choose = choose;
								shown.passkey(question);
							});
					if (choice === 'browser') return BROWSER;
					if (choice === 'off') {
						await send({ type: 'wirevault:passkey-off' });
						return BROWSER;
					}
					const done = await send<PasskeyDone>({
						type: 'wirevault:passkey-confirm',
						request,
						choice: choice.pick,
					});
					if (!done) return BROWSER;
					if (!('failed' in done)) return done;
					question = { ...asked, error: done.failed };
				}
			} finally {
				shown.passkey(null);
			}
		}

		window.addEventListener('message', (ev: MessageEvent) => {
			const d = ev.data as
				| {
						source?: string;
						id?: unknown;
						request?: unknown;
						abort?: unknown;
				  }
				| undefined;
			if (
				ev.source !== window ||
				d?.source !== 'wirevault-passkey' ||
				typeof d.id !== 'number'
			)
				return;
			const id = d.id;
			// The page's signal: the question goes away.
			if (d.abort) {
				if (current?.id === id) {
					current.aborted = true;
					current.choose?.('browser');
				}
				return;
			}
			const reply = (response: PageAnswer) =>
				window.postMessage(
					{ source: 'wirevault-passkey-reply', id, response },
					'/'
				);
			// Only the passkey calls: the page never reaches the other routes.
			const { type } = (d.request ?? {}) as { type?: unknown };
			if (type !== 'create' && type !== 'get') return;
			const request = readRequest(d.request);
			if (!request || current) return reply(REFUSED);
			const call: Call = (current = { id });
			void run(call, request)
				.catch(() => BROWSER)
				.then((response) => {
					current = undefined;
					reply(response);
				});
		});
	},
});
