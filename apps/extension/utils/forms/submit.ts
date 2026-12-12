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
	const field = form.kind === 'login' ? form.password : form.newPassword;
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

// The form `el` (a sent `<form>` or a clicked button) belongs to: its
// `<form>`, or the document or shadow root of a form without one.
function formOf(forms: DetectedForm[], el: Node) {
	return forms.find((f) => {
		const field = f.password ?? f.newPassword;
		const group = field?.form ?? field?.getRootNode();
		return !!group && group.contains(el);
	});
}

/// Calls `send` when a sign-in, registration or change form whose password
/// the user typed (or the generator filled) is submitted, a button of it is
/// clicked (forms that send by script) or the page is left after typing.
/// Returns how to mark a field the generator filled.
export function watchSubmit(
	doc: Document,
	forms: () => DetectedForm[],
	send: (found: Submitted) => void
) {
	// Each field's value after the user's last own input (trusted events).
	const typed = new WeakMap<HTMLInputElement, string>();
	const filled = new WeakSet<HTMLInputElement>();
	doc.addEventListener(
		'input',
		(event) => {
			const field = event.composedPath()[0];
			if (event.isTrusted && field instanceof HTMLInputElement)
				typed.set(field, field.value);
		},
		true
	);
	const take = (form?: DetectedForm) => {
		const found = form && submitted(form, typed, filled);
		if (found) send(found);
	};
	doc.addEventListener(
		'submit',
		(event) => take(formOf(forms(), event.target as Node)),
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
			if (button) take(formOf(forms(), button));
		},
		true
	);
	doc.defaultView?.addEventListener('pagehide', () => forms().forEach(take));
	return (field: HTMLInputElement) => void filled.add(field);
}
