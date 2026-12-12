/// The sign-in forms of a page, its open shadow roots included: which
/// visible fields take the user name, the current and the new password, or
/// a one-time code.

export type FormKind =
	// User name and password.
	| 'login'
	// The first step of a multi-step sign-in.
	| 'username'
	// Its second step.
	| 'password'
	| 'register'
	| 'change'
	// A one-time code (`autocomplete="one-time-code"`).
	| 'code';
export type DetectedForm = {
	kind: FormKind;
	username?: HTMLInputElement;
	// The current password.
	password?: HTMLInputElement;
	newPassword?: HTMLInputElement;
	// The new password again.
	repeat?: HTMLInputElement;
	code?: HTMLInputElement;
};

// Words of name, id, label and placeholder, English and German.
const USER = /user|login|logon|benutzer|anmelde|ident/i;
const MAIL = /e-?mail/i;
const NEW = /new|neu|confirm|repeat|retype|again|wiederhol|bestätig/i;
const CURRENT = /current|old|bisher|alte/i;
const SKIP = /search|such|captcha|one-time|otp|coupon|gutschein/i;
const TEXT = new Set(['text', 'email', 'tel']);

const words = (el: HTMLInputElement) =>
	[
		el.name,
		el.id,
		el.placeholder,
		el.getAttribute('aria-label'),
		...[...(el.labels ?? [])].map((l) => l.textContent),
	].join(' ');
const autocomplete = (el: HTMLInputElement, token: string) =>
	(el.getAttribute('autocomplete') ?? '')
		.toLowerCase()
		.split(/\s+/)
		.includes(token);

const isPassword = (el: HTMLInputElement) =>
	el.type === 'password' ||
	autocomplete(el, 'current-password') ||
	autocomplete(el, 'new-password');
const isText = (el: HTMLInputElement) =>
	TEXT.has(el.type) &&
	!isPassword(el) &&
	!autocomplete(el, 'one-time-code') &&
	!SKIP.test(words(el));
const isCode = (el: HTMLInputElement) => autocomplete(el, 'one-time-code');
// Says it is the user name, not just some text.
const named = (el: HTMLInputElement) =>
	autocomplete(el, 'username') || USER.test(words(el));

function ariaHidden(el: Element) {
	for (
		let at: Element | null = el;
		at;
		at = at.parentElement ?? (at.getRootNode() as ShadowRoot).host ?? null
	)
		if (at.getAttribute('aria-hidden') === 'true') return true;
	return false;
}

/// Shown to the user: not hidden by CSS or ARIA, not transparent, not
/// tiny, not moved out of the page (global constraints, "Autofill-Regeln").
export function visible(el: HTMLElement) {
	if (
		ariaHidden(el) ||
		!el.checkVisibility({
			checkOpacity: true,
			checkVisibilityCSS: true,
			opacityProperty: true,
			visibilityProperty: true,
		})
	)
		return false;
	const r = el.getBoundingClientRect();
	return (
		r.width > 1 &&
		r.height > 1 &&
		r.right + window.scrollX > 0 &&
		r.bottom + window.scrollY > 0
	);
}

/// The open shadow roots in `node` (its own too), nested ones included.
export function shadowRoots(node: ParentNode): ShadowRoot[] {
	const found: ShadowRoot[] = [];
	const visit = (el: Element) => {
		if (!el.shadowRoot) return;
		found.push(el.shadowRoot);
		for (const inner of el.shadowRoot.querySelectorAll('*')) visit(inner);
	};
	if ((node as Node).nodeType === Node.ELEMENT_NODE) visit(node as Element);
	for (const el of node.querySelectorAll('*')) visit(el);
	return found;
}

// One group's fields in page order.
function classify(fields: HTMLInputElement[]): DetectedForm | null {
	const passwords = fields.filter(isPassword);
	// The user name field before `field`: the last named one, else the last.
	const userBefore = (field: HTMLInputElement) => {
		const texts = fields.slice(0, fields.indexOf(field)).filter(isText);
		return (
			texts.findLast((t) => named(t) || MAIL.test(words(t))) ??
			texts.at(-1)
		);
	};
	if (!passwords.length) {
		const texts = fields.filter(isText);
		const code = fields.find(isCode);
		if (code) return { kind: 'code', code };
		return texts.length === 1 && named(texts[0])
			? { kind: 'username', username: texts[0] }
			: null;
	}
	const current = passwords.filter(
		(p) =>
			autocomplete(p, 'current-password') ||
			(!autocomplete(p, 'new-password') && CURRENT.test(words(p)))
	);
	const fresh = passwords.filter(
		(p) =>
			!current.includes(p) &&
			(autocomplete(p, 'new-password') || NEW.test(words(p)))
	);
	if (
		passwords.length > 2 ||
		(passwords.length === 2 && current.length) ||
		(current.length && fresh.length)
	) {
		const password = current[0] ?? passwords[0];
		const [newPassword, repeat] = passwords.filter((p) => p !== password);
		return {
			kind: 'change',
			username: userBefore(password),
			password,
			newPassword,
			repeat,
		};
	}
	if (passwords.length === 2 || fresh.length) {
		const [newPassword, repeat] = passwords;
		return {
			kind: 'register',
			username: userBefore(newPassword),
			newPassword,
			repeat,
		};
	}
	const [password] = passwords;
	const username = userBefore(password);
	return { kind: username ? 'login' : 'password', username, password };
}

// Without a `<form>`: the smallest element around the input that holds
// another of `loose`, so a sign-in and a registration side by side in one
// app stay apart; else its document or shadow root.
function nearest(el: HTMLInputElement, loose: HTMLInputElement[]) {
	for (let at = el.parentElement; at; at = at.parentElement)
		if (loose.some((other) => other !== el && at.contains(other)))
			return at;
	return el.getRootNode();
}

/// The forms in the page's `roots` (the document and its open shadow
/// roots, see shadowRoots): visible, usable inputs grouped by their
/// `<form>`, or by nearness without one.
export function detectForms(
	roots: Iterable<Document | ShadowRoot>
): DetectedForm[] {
	const usable = [...roots]
		.flatMap((root) => [...root.querySelectorAll('input')])
		.filter(
			(el) =>
				!el.disabled &&
				!el.readOnly &&
				(isPassword(el) || isText(el) || isCode(el)) &&
				visible(el)
		);
	const loose = usable.filter((el) => !el.form);
	const groups = new Map<Node, HTMLInputElement[]>();
	for (const el of usable) {
		const group = el.form ?? nearest(el, loose);
		groups.set(group, [...(groups.get(group) ?? []), el]);
	}
	return [...groups.values()]
		.map(classify)
		.filter((f): f is DetectedForm => f !== null);
}
