import type { DetectedForm } from './detect';

/// What a sign-in or registration form held when the user sent it: the
/// background offers to save or update it (it takes the address from the
/// browser, not from here).

export type Submitted = {
	kind: 'login' | 'register';
	user: string;
	password: string;
};

function submitted(form: DetectedForm): Submitted | null {
	if (form.kind !== 'login' && form.kind !== 'register') return null;
	const password =
		(form.kind === 'login' ? form.password : form.newPassword)?.value ?? '';
	if (!password) return null;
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

/// Calls `send` when a sign-in or registration form is submitted, a button
/// of it is clicked (forms that send by script) or the page is left after
/// typing.
export function watchSubmit(
	doc: Document,
	forms: () => DetectedForm[],
	send: (found: Submitted) => void
) {
	const take = (form?: DetectedForm) => {
		const found = form && submitted(form);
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
