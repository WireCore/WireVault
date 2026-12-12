import type { Answer } from '@@/utils/candidates';
import { detectForms, type DetectedForm } from '@@/utils/forms/detect';

const name = (el?: HTMLInputElement) => (el ? el.id || el.name : undefined);

// Registered at runtime on every page and frame once the user granted
// `<all_urls>` (entrypoints/background.ts). Finds the sign-in forms and asks
// the background which entries fit this frame; it reads no storage, and the
// background takes the frame's address from the browser, not from here.
export default defineContentScript({
	registration: 'runtime',
	main() {
		let forms: DetectedForm[] = [];
		let answer: Answer | null = null;
		let asked = '';
		const watched = new WeakSet<HTMLInputElement>();

		// Never an error into the page (Review Focus 3).
		function scan() {
			try {
				forms = detectForms(document);
			} catch {
				forms = [];
			}
			for (const { kind, username } of forms)
				if (kind === 'username' && username && !watched.has(username)) {
					watched.add(username);
					// The first step of a multi-step sign-in: the background
					// keeps the name for the second.
					username.addEventListener(
						'change',
						() =>
							void browser.runtime
								.sendMessage({
									type: 'wirevault:username',
									user: username.value,
								})
								.catch(() => {})
					);
				}
			if (!forms.length || asked === location.href) return;
			asked = location.href;
			browser.runtime
				.sendMessage({ type: 'wirevault:candidates' })
				.then((reply: Answer | undefined) => (answer = reply ?? null))
				.catch(() => (asked = ''));
		}

		scan();
		// Forms that scripts render later.
		let timer: ReturnType<typeof setTimeout> | undefined;
		new MutationObserver(() => {
			clearTimeout(timer);
			timer = setTimeout(scan, 300);
		}).observe(document.documentElement, {
			childList: true,
			subtree: true,
		});

		// The background asks what this frame found.
		browser.runtime.onMessage.addListener(
			(message: { type?: string }, _sender, reply) => {
				if (message?.type !== 'wirevault:forms') return;
				reply({
					forms: forms.map((f) => ({
						kind: f.kind,
						username: name(f.username),
						password: name(f.password),
						newPassword: name(f.newPassword),
					})),
					answer,
				});
			}
		);
	},
});
