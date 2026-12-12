import type { DetectedForm } from './detect';

/// What a sign-in, registration or change form held when the user sent it:
/// the background offers to save or update it (it takes the address from
/// the browser, not from here).

export type Submitted = {
	kind: 'login' | 'register' | 'change';
	user: string;
	// For a change form the new password, never the current one.
	password: string;
	// The extension filled it (generator): the background keeps it only if
	// it is the password it generated for this tab and site.
	generated?: true;
};

// The password only if the user typed it (pasted, dropped): a value a page
// script set could test guesses against the stored one (no question when
// equal), and an autofilled one equals it anyway. Or the field was filled
// by the generator, which the background checks. Only the values count:
// a page may send the form by script (`requestSubmit`).
function submitted(
	form: DetectedForm,
	typed: WeakMap<HTMLInputElement, string>,
	filled: WeakSet<HTMLInputElement>
): Submitted | null {
	if (
		form.kind !== 'login' &&
		form.kind !== 'register' &&
		form.kind !== 'change'
	)
		return null;
	const field = passwordOf(form);
	const password = field?.value ?? '';
	if (!field || !password) return null;
	const own = typed.get(field) === password;
	if (!own && !filled.has(field)) return null;
	return {
		kind: form.kind,
		user: form.username?.value.trim() ?? '',
		password,
		...(own ? {} : { generated: true }),
	};
}

// The password a form sends: a change form's new one.
const passwordOf = (form: DetectedForm) =>
	form.kind === 'login' ? form.password : form.newPassword;

// The form `el` (a sent `<form>` or a clicked button) belongs to: its
// `<form>`, or the document or shadow root of a form without one.
function formOf(forms: DetectedForm[], el: Node) {
	return forms.find((f) => {
		const field = f.password ?? f.newPassword;
		const group = field?.form ?? field?.getRootNode();
		return !!group && group.contains(el);
	});
}

/// Calls `send` with what a sign-in, registration or change form holds whose
/// password the user typed (or the generator filled): 300 ms after the user
/// paused typing or after a fill (`final` false: a page left while the
/// browser stopped the service worker loses its last message), and when it
/// is submitted, a button of it is clicked (forms that send by script) or
/// the page is left (`final` true). With null once a password that went out
/// is no longer the typed or filled one (the page changed it): the
/// background drops it. Returns how to mark a field the generator filled.
export function watchSubmit(
	doc: Document,
	forms: () => DetectedForm[],
	send: (found: Submitted | null, final: boolean) => void
) {
	// Each field's value after the user's last own input (trusted events).
	const typed = new WeakMap<HTMLInputElement, string>();
	const filled = new WeakSet<HTMLInputElement>();
	// The password fields whose value went out.
	const out = new WeakSet<HTMLInputElement>();
	const take = (form: DetectedForm | undefined, final: boolean) => {
		const field = form && passwordOf(form);
		if (!form || !field) return;
		const found = submitted(form, typed, filled);
		if (found) out.add(field);
		else if (!out.delete(field)) return;
		send(found, final);
	};
	let timer: ReturnType<typeof setTimeout> | undefined;
	const soon = () => {
		clearTimeout(timer);
		timer = setTimeout(() => forms().forEach((f) => take(f, false)), 300);
	};
	doc.addEventListener(
		'input',
		(event) => {
			const field = event.composedPath()[0];
			if (event.isTrusted && field instanceof HTMLInputElement) {
				typed.set(field, field.value);
				soon();
			}
		},
		true
	);
	doc.addEventListener(
		'submit',
		(event) => take(formOf(forms(), event.target as Node), true),
		true
	);
	doc.addEventListener(
		'click',
		(event) => {
			const target = event.composedPath()[0];
			const button =
				target instanceof Element &&
				target.closest(
					'button, input[type="submit"], input[type="button"], [role="button"]'
				);
			if (button) take(formOf(forms(), button), true);
		},
		true
	);
	doc.defaultView?.addEventListener('pagehide', () =>
		forms().forEach((f) => take(f, true))
	);
	return (field: HTMLInputElement) => {
		filled.add(field);
		soon();
	};
}
