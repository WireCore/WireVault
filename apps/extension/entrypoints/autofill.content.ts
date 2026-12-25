import type { Answer } from '@@/utils/candidates';
import {
	detectForms,
	type DetectedForm,
	type Field,
} from '@@/utils/forms/detect';
import { watchPage } from '@@/utils/forms/watch';
import {
	fill,
	fillable,
	fillSlots,
	secure,
	setValue,
	type Values,
} from '@@/utils/forms/fill';
import { watchSubmit } from '@@/utils/forms/submit';
import type { Offer } from '@@/utils/saving';
import type { SlotValues } from '@@/utils/wallet';
import type { Menu } from './inline-menu.content';

const name = (el?: Field) => (el ? el.id || el.name : undefined);

// The forms the overlay fills from entries (sign-in, card and address), and
// those it offers the generator in (their new password fields).
const FILLED = new Set([
	'login',
	'username',
	'password',
	'code',
	'card',
	'address',
]);
const GENERATED = new Set(['register', 'change']);

type Filled =
	| { state: 'locked' }
	| (Values & { hasCode?: boolean })
	| SlotValues
	| undefined;

// A form's fields the overlay belongs to.
const fieldsOf = (f: DetectedForm): (Field | undefined)[] =>
	f.fields
		? Object.values(f.fields)
		: FILLED.has(f.kind)
			? [f.username, f.password, f.code]
			: GENERATED.has(f.kind)
				? [f.newPassword, f.repeat]
				: [];

// The focused element, inside the page's open shadow roots too.
function focused() {
	let at = document.activeElement;
	while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
	return at;
}

// Registered at runtime on every page and frame once the user granted
// `<all_urls>` (entrypoints/background.ts), at document_start: the user's
// typing is recorded before any page script can listen (utils/forms/
// submit.ts); the rest starts with the DOM. Finds the sign-in forms, asks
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
		let anchor: { form: DetectedForm; field: Field } | undefined;
		// This page sent a sign-in form and stays (a script signs in): the
		// question comes once the form is gone.
		let sent = false;
		// The question shown; the answers name its capture.
		let offered: Offer | null = null;
		// Cut off from the extension (send).
		let gone = false;

		// Never an error into the page (Review Focus 3). After an update or
		// removal of the extension this script is cut off (the browser
		// throws right away): the overlay goes and does not come back.
		const send = <T>(message: object): Promise<T | undefined> => {
			try {
				return browser.runtime
					.sendMessage(message)
					.then((reply) => reply as T | undefined)
					.catch(() => undefined);
			} catch {
				gone = true;
				shown?.host?.remove();
				shown = undefined;
				return Promise.resolve(undefined);
			}
		};
		// What the background is asked for: a code, cards or addresses
		// (`kind`), else logins.
		const code = (form: DetectedForm) =>
			form.kind === 'code'
				? { code: true }
				: form.fields
					? { kind: form.kind }
					: {};

		const formOf = (el: unknown) =>
			el instanceof HTMLInputElement || el instanceof HTMLSelectElement
				? forms.find((f) => fieldsOf(f).includes(el))
				: undefined;

		// What the user sent; `mark` notes a field the generator filled.
		const mark = watchSubmit(
			window,
			() => forms,
			(found, final, form) => {
				if (!found)
					return void send({ type: 'wirevault:withdraw', form });
				if (final) sent = window === window.top;
				void send({ type: 'wirevault:submitted', ...found, form });
			}
		);

		function loadMenu() {
			if (gone) return Promise.resolve(undefined);
			menu ??= send<boolean>({ type: 'wirevault:menu' }).then((ok) => {
				// Only on the background's yes (fail closed). Not on the
				// WireVault web app itself (it says no): not asked again on
				// this page; no answer or any other: next time again.
				if (ok !== true || gone) {
					if (ok !== false) menu = undefined;
					return undefined;
				}
				// Not injected (the frame navigated), or a page element of
				// that name (DOM clobbering): next time again.
				if (typeof globalThis.wirevaultMenu !== 'function') {
					menu = undefined;
					return undefined;
				}
				shown = globalThis.wirevaultMenu({
					icon: () => void open(),
					pick: (id) => void pick(id),
					generate: () => void generate(),
					save: (vault) =>
						void respond({ type: 'wirevault:save', vault }),
					never: () => void respond({ type: 'wirevault:never' }),
					dismiss: () => {
						const id = offered?.id;
						void show(null);
						void send({ type: 'wirevault:dismiss', id });
					},
				});
				return shown;
			});
			return menu;
		}

		// The icon on the field.
		function attach(field: Field) {
			const form = formOf(field);
			if (!form) return;
			anchor = { form, field };
			void loadMenu().then((m) => m?.show(field));
		}

		// The list, asked for now (unless the caller just did): after
		// unlocking, new entries or prerendering there is no stale answer.
		// From the keyboard (`enter`): the focus moves into it, and a locked
		// vault opens no window.
		async function open(known?: Answer, enter = false) {
			const at = anchor;
			if (!at) return;
			if (GENERATED.has(at.form.kind)) return offerGenerator(enter);
			const reply =
				known ??
				(await send<Answer>({
					type: 'wirevault:candidates',
					...code(at.form),
				}));
			if (reply?.state !== 'unlocked') {
				if (enter) return;
				shown?.hide();
				void send({ type: 'wirevault:unlock' });
				return;
			}
			const m = await loadMenu();
			m?.list(reply.candidates);
			if (enter) m?.enter();
		}

		// The generator, where the background offers it (not in a foreign
		// frame: nothing generated there could be saved).
		async function offerGenerator(enter: boolean) {
			const reply = await send<
				{ state: 'locked' } | { state: 'unlocked'; offered: boolean }
			>({ type: 'wirevault:generator' });
			if (reply?.state !== 'unlocked') {
				if (enter) return;
				shown?.hide();
				void send({ type: 'wirevault:unlock' });
			} else if (reply.offered) {
				const m = await loadMenu();
				m?.generator();
				if (enter) m?.enter();
			} else shown?.hide();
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
			// A card or address form names its slots: the reply carries
			// only those.
			const values = await send<Filled>({
				type: 'wirevault:fill',
				id,
				...code(at.form),
				...(at.form.fields
					? { slots: Object.keys(at.form.fields) }
					: {}),
			});
			shown?.hide();
			if (!values) return;
			if ('state' in values) {
				void send({ type: 'wirevault:unlock' });
				return;
			}
			const { filled, missed } = at.form.fields
				? fillSlots(at.form, values as SlotValues, shown?.host)
				: fill(at.form, values as Values, shown?.host);
			// A card or address that went in counts as used (the list's
			// order).
			if (filled && at.form.fields)
				void send({ type: 'wirevault:used', id, kind: at.form.kind });
			// The code only for a login that went in.
			const copied =
				!!filled &&
				'hasCode' in values &&
				!!values.hasCode &&
				(await send<boolean>({ type: 'wirevault:copy-code', id })) ===
					true;
			const hints = [
				...(missed ? (['unseen'] as const) : []),
				...(copied ? (['copied'] as const) : []),
			];
			if (hints.length) shown?.hint(at.field, hints);
		}

		// A sign-in form still shows that user name: the sign-in failed (the
		// page came again, or rendered the form anew), so no question.
		const failed = (user: string) =>
			!!user &&
			forms.some(
				(f) =>
					f.kind === 'login' &&
					f.username?.value.trim().toLowerCase() ===
						user.toLowerCase()
			);
		async function show(found: Offer | null) {
			offered = found;
			(found ? await loadMenu() : shown)?.offer(found);
		}
		// The question to save a login this tab sent (top frame only).
		async function offer() {
			const found = await send<Offer | null>({ type: 'wirevault:offer' });
			if (found && !failed(found.sent)) await show(found);
		}
		// The user's answer to the question shown; the background's reply:
		// done (null) or the question again (changed meanwhile, refused, a
		// newer capture).
		async function respond(message: object) {
			await show(
				(await send<Offer | null>({ ...message, id: offered?.id })) ??
					null
			);
		}

		// Ctrl+Shift+L, in the frame with the focus: the only login fills
		// right away (unless it asks first); several, cards and addresses
		// open the list.
		async function shortcut() {
			const active = focused();
			if (!document.hasFocus() || active instanceof HTMLIFrameElement)
				return;
			// Without a focused field: the first form shown in the window
			// now (never scrolled to: that could bring a decoy into view).
			const first = (f: DetectedForm) =>
				fieldsOf(f).find((field) => field !== undefined)!;
			const own = formOf(active);
			const form =
				(own && FILLED.has(own.kind) ? own : undefined) ??
				forms.find(
					(f) => FILLED.has(f.kind) && fillable(first(f), shown?.host)
				);
			if (!form) return;
			const field =
				formOf(active) === form ? (active as Field) : first(form);
			anchor = { form, field };
			const reply = await send<Answer>({
				type: 'wirevault:candidates',
				...code(form),
			});
			const [only, ...more] =
				reply?.state === 'unlocked' ? reply.candidates : [];
			// Never a card or address without the user's pick: the page sees
			// the shortcut's keys and could move the focus into its own
			// card form first.
			if (only && !only.downgrade && !form.fields && !more.length)
				return pick(only.id);
			(await loadMenu())?.show(field);
			await open(reply);
		}

		function scan(roots: (Document | ShadowRoot)[]) {
			try {
				// Card forms only where it is secure (https, a form that
				// sends to https): a card number and check code never go
				// elsewhere (the background and the fill refuse them too).
				forms = detectForms(roots).filter(
					(f) =>
						f.kind !== 'card' ||
						Object.values(f.fields ?? {}).every(secure)
				);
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
			if (offered && failed(offered.sent)) void show(null);
			// A field focused before it was found (autofocus).
			const active = focused();
			if (formOf(active) && anchor?.field !== active)
				attach(active as Field);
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

		// The rest once the DOM is there.
		if (document.readyState === 'loading')
			document.addEventListener('DOMContentLoaded', start, {
				once: true,
			});
		else start();
		function start() {
			// Now and for forms that scripts render later.
			const rescan = watchPage(document, scan);
			rescan();
			// After a sign-in that loaded this page.
			if (window === window.top) void offer();

			// The icon follows the focus; anything else closes the overlay.
			const inMenu = (event: Event) =>
				!!shown?.host && event.composedPath().includes(shown.host);
			document.addEventListener(
				'focusin',
				(event) => {
					const target = event.composedPath()[0];
					if (inMenu(event)) return;
					// A field no scan has seen yet (in a new shadow root,
					// shown by a style change): once until the page changes.
					if (
						(target instanceof HTMLInputElement ||
							target instanceof HTMLSelectElement) &&
						!formOf(target)
					)
						rescan(target);
					if (formOf(target)) attach(target as Field);
					else shown?.hide();
				},
				true
			);
			// The keyboard on the field: arrow down opens the list and moves into
			// it, Escape closes it. Only the user's keys (no page script).
			document.addEventListener(
				'keydown',
				(event) => {
					if (
						!event.isTrusted ||
						event.composedPath()[0] !== anchor?.field
					)
						return;
					// A select keeps its own arrow keys.
					if (
						event.key === 'ArrowDown' &&
						!(anchor.field instanceof HTMLSelectElement) &&
						!event.altKey &&
						!event.ctrlKey &&
						!event.metaKey &&
						!event.shiftKey
					)
						void open(undefined, true);
					else if (event.key === 'Escape') shown?.close();
				},
				true
			);
			document.addEventListener(
				'pointerdown',
				(event) => {
					if (
						!inMenu(event) &&
						event.composedPath()[0] !== anchor?.field
					)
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
							fields:
								f.fields &&
								Object.fromEntries(
									Object.entries(f.fields).map(([s, el]) => [
										s,
										name(el),
									])
								),
						})),
						answer,
					});
				}
			);
		}
	},
});
