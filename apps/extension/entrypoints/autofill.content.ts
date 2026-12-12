import type { Answer } from '@@/utils/candidates';
import { detectForms, type DetectedForm } from '@@/utils/forms/detect';
import { fill, fillable, setValue, type Values } from '@@/utils/forms/fill';
import { watchSubmit } from '@@/utils/forms/submit';
import type { Offer } from '@@/utils/saving';
import type { Menu } from './inline-menu.content';

const name = (el?: HTMLInputElement) => (el ? el.id || el.name : undefined);

// The forms the overlay fills from entries, and those it offers the
// generator in (their new password fields).
const FILLED = new Set(['login', 'username', 'password', 'code']);
const GENERATED = new Set(['register', 'change']);

type Filled = { state: 'locked' } | (Values & { copied?: boolean }) | undefined;

// The focused element, inside the page's open shadow roots too.
function focused() {
	let at = document.activeElement;
	while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
	return at;
}

// Registered at runtime on every page and frame once the user granted
// `<all_urls>` (entrypoints/background.ts). Finds the sign-in forms, asks
// the background which entries fit this frame and fills one after the user
// picked it; after a sign-in, the top frame shows the question to save. It
// reads no storage, and the background takes the frame's address from the
// browser, not from here.
export default defineContentScript({
	registration: 'runtime',
	main() {
		let forms: DetectedForm[] = [];
		let answer: Answer | null = null;
		let asked = '';
		const watched = new WeakSet<HTMLInputElement>();
		// The overlay, loaded on first use (inline-menu.content.ts).
		let menu: Promise<Menu | undefined> | undefined;
		let shown: Menu | undefined;
		// The field the overlay belongs to.
		let anchor: { form: DetectedForm; field: HTMLInputElement } | undefined;
		// This page sent a sign-in form and stays (a script signs in): the
		// question comes once the form is gone.
		let sent = false;

		// Never an error into the page (Review Focus 3).
		const send = <T>(message: object) =>
			browser.runtime
				.sendMessage(message)
				.then((reply) => reply as T | undefined)
				.catch(() => undefined);
		const code = (form: DetectedForm) =>
			form.kind === 'code' ? { code: true } : {};

		const formOf = (el: unknown) =>
			el instanceof HTMLInputElement
				? forms.find((f) =>
						(FILLED.has(f.kind)
							? [f.username, f.password, f.code]
							: GENERATED.has(f.kind)
								? [f.newPassword, f.repeat]
								: []
						).includes(el)
					)
				: undefined;

		// What the user sent; `mark` notes a field the generator filled.
		const mark = watchSubmit(
			document,
			() => forms,
			(found, final) => {
				if (!found) return void send({ type: 'wirevault:withdraw' });
				if (final) sent = window === window.top;
				void send({ type: 'wirevault:submitted', ...found });
			}
		);

		function loadMenu() {
			menu ??= send<boolean>({ type: 'wirevault:menu' }).then((ok) => {
				// Not on the WireVault web app itself (the background says
				// so); not asked again on this page.
				if (ok === false) return undefined;
				shown = globalThis.wirevaultMenu?.({
					icon: () => void open(),
					pick: (id) => void pick(id),
					generate: () => void generate(),
					save: (vault) =>
						void respond({ type: 'wirevault:save', vault }),
					never: () => void respond({ type: 'wirevault:never' }),
					dismiss: () => {
						shown?.offer(null);
						void send({ type: 'wirevault:dismiss' });
					},
				});
				// Not injected (the frame navigated): next time again.
				if (!shown) menu = undefined;
				return shown;
			});
			return menu;
		}

		// The icon on the field.
		function attach(field: HTMLInputElement) {
			const form = formOf(field);
			if (!form) return;
			anchor = { form, field };
			void loadMenu().then((m) => m?.show(field));
		}

		// The list, asked for now (unless the caller just did): after
		// unlocking, new entries or prerendering there is no stale answer.
		async function open(known?: Answer) {
			const at = anchor;
			if (!at) return;
			if (GENERATED.has(at.form.kind)) return offerGenerator();
			const reply =
				known ??
				(await send<Answer>({
					type: 'wirevault:candidates',
					...code(at.form),
				}));
			if (reply?.state !== 'unlocked') {
				shown?.hide();
				void send({ type: 'wirevault:unlock' });
				return;
			}
			(await loadMenu())?.list(reply.candidates);
		}

		// The generator, where the background offers it (not in a foreign
		// frame: nothing generated there could be saved).
		async function offerGenerator() {
			const reply = await send<
				{ state: 'locked' } | { state: 'unlocked'; offered: boolean }
			>({ type: 'wirevault:generator' });
			if (reply?.state !== 'unlocked') {
				shown?.hide();
				void send({ type: 'wirevault:unlock' });
			} else if (reply.offered) (await loadMenu())?.generator();
			else shown?.hide();
		}

		// The user chose to generate (a trusted click): the background's
		// password into the new password fields, never the current one.
		async function generate() {
			const at = anchor;
			if (!at) return;
			const reply = await send<
				| { password: string }
				| { state: 'locked' }
				| Record<string, never>
			>({ type: 'wirevault:generate' });
			shown?.hide();
			if (reply && 'state' in reply)
				void send({ type: 'wirevault:unlock' });
			if (!reply || !('password' in reply)) return;
			for (const field of [at.form.newPassword, at.form.repeat])
				if (field && fillable(field, shown?.host)) {
					setValue(field, reply.password);
					mark(field);
				}
		}

		// The user picked entry `id` (a trusted click or the shortcut).
		async function pick(id: string) {
			const at = anchor;
			if (!at) return;
			const values = await send<Filled>({
				type: 'wirevault:fill',
				id,
				...code(at.form),
			});
			shown?.hide();
			if (!values) return;
			if ('state' in values) {
				void send({ type: 'wirevault:unlock' });
				return;
			}
			if (fill(at.form, values, shown?.host) && values.copied)
				shown?.hint(at.field);
		}

		// The question to save a login this tab sent (top frame only).
		async function offer() {
			const found = await send<Offer | null>({ type: 'wirevault:offer' });
			if (found) (await loadMenu())?.offer(found);
		}
		// The user's answer; the background's reply: done (null) or the
		// question again (changed meanwhile, refused).
		async function respond(message: object) {
			shown?.offer((await send<Offer | null>(message)) ?? null);
		}

		// Ctrl+Shift+L, in the frame with the focus: the only entry fills
		// right away (unless it asks first), several open the list.
		async function shortcut() {
			const active = focused();
			if (!document.hasFocus() || active instanceof HTMLIFrameElement)
				return;
			// Without a focused field: the first form shown in the window
			// now (never scrolled to: that could bring a decoy into view).
			const first = (f: DetectedForm) =>
				(f.username ?? f.password ?? f.code)!;
			const own = formOf(active);
			const form =
				(own && FILLED.has(own.kind) ? own : undefined) ??
				forms.find(
					(f) => FILLED.has(f.kind) && fillable(first(f), shown?.host)
				);
			if (!form) return;
			const field =
				formOf(active) === form
					? (active as HTMLInputElement)
					: first(form);
			anchor = { form, field };
			const reply = await send<Answer>({
				type: 'wirevault:candidates',
				...code(form),
			});
			const [only, ...more] =
				reply?.state === 'unlocked' ? reply.candidates : [];
			if (only && !only.downgrade && !more.length) return pick(only.id);
			(await loadMenu())?.show(field);
			await open(reply);
		}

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
							void send({
								type: 'wirevault:username',
								user: username.value,
							})
					);
				}
			if (
				sent &&
				!forms.some((f) => f.kind === 'login' || GENERATED.has(f.kind))
			) {
				sent = false;
				void offer();
			}
			// A field focused before it was found (autofocus).
			const active = focused();
			if (formOf(active) && anchor?.field !== active)
				attach(active as HTMLInputElement);
			// The e2e build only: what the frame is offered, read by the
			// specs (`wirevault:forms`); a store build asks on the click.
			if (
				!import.meta.env.WIREVAULT_E2E ||
				!forms.length ||
				asked === location.href
			)
				return;
			asked = location.href;
			void send<Answer>({ type: 'wirevault:candidates' }).then(
				(reply) => {
					if (reply) answer = reply;
					else asked = '';
				}
			);
		}

		scan();
		// After a sign-in that loaded this page.
		if (window === window.top) void offer();
		// Forms that scripts render later.
		let timer: ReturnType<typeof setTimeout> | undefined;
		new MutationObserver(() => {
			clearTimeout(timer);
			timer = setTimeout(scan, 300);
		}).observe(document.documentElement, {
			childList: true,
			subtree: true,
		});

		// The icon follows the focus; anything else closes the overlay.
		const inMenu = (event: Event) =>
			!!shown?.host && event.composedPath().includes(shown.host);
		document.addEventListener(
			'focusin',
			(event) => {
				const target = event.composedPath()[0];
				if (inMenu(event)) return;
				if (formOf(target)) attach(target as HTMLInputElement);
				else shown?.hide();
			},
			true
		);
		document.addEventListener(
			'pointerdown',
			(event) => {
				if (!inMenu(event) && event.composedPath()[0] !== anchor?.field)
					shown?.hide();
			},
			true
		);

		// The background passes on the shortcut and says when the vault was
		// unlocked for this frame; the e2e specs ask what it found.
		browser.runtime.onMessage.addListener(
			(message: { type?: string }, _sender, reply) => {
				if (message?.type === 'wirevault:shortcut')
					void shortcut().catch(() => {});
				if (message?.type === 'wirevault:unlocked' && anchor)
					void loadMenu()
						.then((m) => m?.show(anchor!.field))
						.then(() => open())
						.catch(() => {});
				if (
					!import.meta.env.WIREVAULT_E2E ||
					message?.type !== 'wirevault:forms'
				)
					return;
				reply({
					forms: forms.map((f) => ({
						kind: f.kind,
						username: name(f.username),
						password: name(f.password),
						newPassword: name(f.newPassword),
						code: name(f.code),
					})),
					answer,
				});
			}
		);
	},
});
