import type { DetectedForm } from './detect';

/// What a sign-in or registration form held when the user sent it: the
/// background offers to save or update it (it takes the address from the
/// browser, not from here).

export type Submitted = {
	kind: 'login' | 'register';
	user: string;
	password: string;
};

// The password only if the user typed it (pasted, dropped): a value a page
// script set could test guesses against the stored one (no question when
// equal), and an autofilled one equals it anyway. Only the values count:
// a page may send the form by script (`requestSubmit`).
function submitted(
	form: DetectedForm,
	typed: WeakMap<HTMLInputElement, string>
): Submitted | null {
	if (form.kind !== 'login' && form.kind !== 'register') return null;
	const field = form.kind === 'login' ? form.password : form.newPassword;
	const password = field?.value ?? '';
	if (!password || typed.get(field!) !== password) return null;
	return {
		kind: form.kind,
		user: form.username?.value.trim() ?? '',
		password,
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

/// Calls `send` when a sign-in or registration form whose password the
/// user typed is submitted, a button of it is clicked (forms that send by
/// script) or the page is left after typing.
export function watchSubmit(
	doc: Document,
	forms: () => DetectedForm[],
	send: (found: Submitted) => void
) {
	// Each field's value after the user's last own input (trusted events).
	const typed = new WeakMap<HTMLInputElement, string>();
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
		const found = form && submitted(form, typed);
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
}
