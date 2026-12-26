/// The sign-in forms of a page, its open shadow roots included: which
/// visible fields take the user name, the current and the new password, or
/// a one-time code; and its card and address forms, which field takes
/// what (global constraints, "Karten und Adressen im Autofill").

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
	| 'code'
	// A payment card, filled from `card` entries.
	| 'card'
	// A postal address, name or contact details, from `identity` entries.
	| 'address';
/// What a field of a card or address form takes: the `cc-*` ones the
/// card's, the rest the address's.
export type Slot =
	| 'ccName'
	| 'ccNumber'
	// Month and year in one field, or each in its own.
	| 'ccExp'
	| 'ccExpMonth'
	| 'ccExpYear'
	| 'ccCsc'
	| 'name'
	| 'givenName'
	| 'familyName'
	| 'organization'
	// All street lines, or the first and the rest.
	| 'street'
	| 'line1'
	| 'line2'
	| 'postalCode'
	| 'city'
	| 'region'
	| 'country'
	| 'email'
	| 'tel';
export type Field = HTMLInputElement | HTMLSelectElement;
export type DetectedForm = {
	kind: FormKind;
	username?: HTMLInputElement;
	// The current password.
	password?: HTMLInputElement;
	newPassword?: HTMLInputElement;
	// The new password again.
	repeat?: HTMLInputElement;
	code?: HTMLInputElement;
	// A card or address form: the first field for each slot, in page order.
	fields?: Partial<Record<Slot, Field>>;
};

// Words of name, id, label and placeholder, English and German.
const USER = /user|login|logon|benutzer|anmelde|ident/i;
const MAIL = /e-?mail/i;
const NEW = /new|neu|confirm|repeat|retype|again|wiederhol|bestätig/i;
const CURRENT = /current|old|bisher|alte/i;
const SKIP = /search|such|captcha|one-time|otp|coupon|gutschein/i;
const TEXT = new Set(['text', 'email', 'tel']);

const words = (el: Field) =>
	[
		el.name,
		el.id,
		el.getAttribute('placeholder'),
		el.getAttribute('aria-label'),
		...[...(el.labels ?? [])].map((l) => l.textContent),
	].join(' ');
const autocomplete = (el: Field, token: string) =>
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

/// A card or address field also has a size to type in and is not faint
/// (ancestors' opacity included): a 2×2 px field or one at 1 % opacity
/// next to a shown newsletter box would get the whole address.
export function plain(el: HTMLElement) {
	if (!visible(el)) return false;
	const r = el.getBoundingClientRect();
	if (r.width < 8 || r.height < 8) return false;
	let opacity = 1;
	for (
		let at: Element | null = el;
		at;
		at = at.parentElement ?? (at.getRootNode() as ShadowRoot).host ?? null
	)
		opacity *= Number(getComputedStyle(at).opacity || 1);
	return opacity >= 0.1;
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

// The `autocomplete` tokens of card and address fields (HTML's
// autofill field names).
const AUTOCOMPLETE = new Map<string, Slot>([
	['cc-name', 'ccName'],
	['cc-number', 'ccNumber'],
	['cc-exp', 'ccExp'],
	['cc-exp-month', 'ccExpMonth'],
	['cc-exp-year', 'ccExpYear'],
	['cc-csc', 'ccCsc'],
	['name', 'name'],
	['given-name', 'givenName'],
	['family-name', 'familyName'],
	['organization', 'organization'],
	['street-address', 'street'],
	['address-line1', 'line1'],
	['address-line2', 'line2'],
	['postal-code', 'postalCode'],
	['address-level2', 'city'],
	['address-level1', 'region'],
	['country', 'country'],
	['country-name', 'country'],
	['email', 'email'],
	['tel', 'tel'],
]);
const CARD_SLOTS = new Set<Slot>([
	'ccName',
	'ccNumber',
	'ccExp',
	'ccExpMonth',
	'ccExpYear',
	'ccCsc',
]);
// Without `autocomplete`: words of name, id, label and placeholder, English
// and German, strongest first: the card's own words, then e-mail, phone and
// postal code (an "Enter a valid e-mail" or "gültige PLZ" is no expiry),
// then the expiry, then the rest (an "E-Mail-Adresse" is no street, a
// "Bundesland" no country). The check code only by a clear name.
const FIRST: [Slot, RegExp][] = [
	[
		'ccCsc',
		/cvc|cvv|csc|cvn|security.?code|sicherheitscode|prüf(nummer|ziffer|code)/i,
	],
	['ccNumber', /(card|cc|kredit|karten).?(num|nr|no\b)|cardnumber/i],
	['ccName', /(card|cc|karten).?(holder|owner|name|inhaber)|name.?on.?card/i],
	['email', MAIL],
	['tel', /phone|telefon|\btel\b|mobil|handy/i],
	['postalCode', /zip|postal|post.?code|\bplz\b|postleitzahl/i],
];
const THEN: [Slot, RegExp][] = [
	['givenName', /first.?name|given.?name|vorname|fname/i],
	['familyName', /last.?name|family.?name|surname|nachname|lname/i],
	['name', /full.?name|vollständiger.?name/i],
	['organization', /company|organi[sz]ation|firma|unternehmen/i],
	['line2', /address.?(line)?.?2|adresszusatz/i],
	['city', /city|town|\bort\b|stadt|wohnort/i],
	['region', /state|province|region|bundesland|county/i],
	['country', /country|\bland\b/i],
	['street', /street|address|stra(ss|ß)e|adresse|anschrift/i],
];
// "exp" as a word of its own or before month and year (exp_month, not
// "express" or "export").
const EXPIRY =
	/exp(?:iry|iration|ires|ire|)(?![a-z])|ablauf|gültig.?bis|valid.?(thru|through|until|to)\b|verfall/i;
const CARD = /card|karte|\bcc/i;
const MONTH = /month|monat|\bmm\b/i;
const YEAR = /year|jahr|\b(yy|jj){1,2}\b/i;
// Other cards and numbers: never the payment card's slots.
const NOT_PAYMENT =
	/gift|geschenk|voucher|promo|loyalty|bonus|kunden|customer|member|mitglied|library|bibliothek/i;
// The input types a card or address field has (selects too).
const WALLET_TYPES = new Set(['text', 'email', 'tel', 'number']);

// What the words of a field without `autocomplete` say it takes.
function slotNamed(text: string): Slot | undefined {
	const first = FIRST.find(([, words]) => words.test(text));
	if (first) return first[0];
	const month = MONTH.test(text);
	const year = YEAR.test(text);
	if (EXPIRY.test(text) || (CARD.test(text) && (month || year)))
		return month && !year
			? 'ccExpMonth'
			: year && !month
				? 'ccExpYear'
				: 'ccExp';
	return THEN.find(([, words]) => words.test(text))?.[0];
}

// What a field takes; `strong`: its `autocomplete` says so.
function slotOf(el: Field): { slot: Slot; strong: boolean } | undefined {
	for (const token of (el.getAttribute('autocomplete') ?? '')
		.toLowerCase()
		.split(/\s+/)) {
		const slot = AUTOCOMPLETE.get(token);
		if (slot) return { slot, strong: true };
	}
	const text = words(el);
	if (SKIP.test(text)) return undefined;
	const slot = slotNamed(text);
	if (!slot || (CARD_SLOTS.has(slot) && NOT_PAYMENT.test(text)))
		return undefined;
	return { slot, strong: false };
}

// One group's card and address forms. A card form needs a card number or
// an `autocomplete="cc-*"` field; an address form two fields, not just
// e-mail and phone.
function wallet(fields: [Field, { slot: Slot; strong: boolean }][]) {
	const card = new Map<Slot, Field>();
	const address = new Map<Slot, Field>();
	let strong = false;
	for (const [el, { slot, strong: said }] of fields) {
		const into = CARD_SLOTS.has(slot) ? card : address;
		if (into.has(slot)) continue;
		into.set(slot, el);
		if (into === card) strong ||= said;
	}
	const forms: DetectedForm[] = [];
	if (card.has('ccNumber') || strong)
		forms.push({ kind: 'card', fields: Object.fromEntries(card) });
	const slots = [...address.keys()];
	if (slots.length >= 2 && slots.some((s) => s !== 'email' && s !== 'tel'))
		forms.push({ kind: 'address', fields: Object.fromEntries(address) });
	return forms;
}

// Without a `<form>`: the smallest element around the field that holds
// another of `loose`, so a sign-in and a registration side by side in one
// app stay apart; else its document or shadow root.
function nearest(el: Field, loose: Field[]) {
	for (let at = el.parentElement; at; at = at.parentElement)
		if (loose.some((other) => other !== el && at.contains(other)))
			return at;
	return el.getRootNode();
}

const depth = (node: Node) => {
	let n = 0;
	for (let at = node.parentNode; at; at = at.parentNode) n++;
	return n;
};

// Fields grouped by their `<form>`, or by nearness without one. A container
// of loose fields that holds exactly one other such group (the password
// below a row with the user name and another field) takes it in, innermost
// first: their nearest common container makes one form. Holding several (a
// search field above a sign-in and a registration), or one that is
// `complete` already (a newsletter field beside a whole sign-in), it keeps
// apart.
function group<T>(
	fields: T[],
	el: (item: T) => Field,
	complete: (fields: Field[]) => boolean = () => false
) {
	const loose = fields.map(el).filter((f) => !f.form);
	const near = new Map(loose.map((f) => [f, nearest(f, loose)]));
	const containers = [...new Set(near.values())].sort(
		(a, b) => depth(b) - depth(a)
	);
	const takenBy = new Map<Node, Node>();
	const final = (at: Node): Node => {
		const by = takenBy.get(at);
		return by ? final(by) : at;
	};
	for (const [i, at] of containers.entries()) {
		const inner = containers
			.slice(0, i)
			.filter((c) => !takenBy.has(c) && at.contains(c));
		if (
			inner.length === 1 &&
			(!complete(loose.filter((f) => final(near.get(f)!) === inner[0])) ||
				// A new or confirm password beside a whole row is its registration's.
				loose.some(
					(f) =>
						near.get(f) === at &&
						f instanceof HTMLInputElement &&
						isPassword(f) &&
						(autocomplete(f, 'new-password') || NEW.test(words(f)))
				))
		)
			takenBy.set(inner[0], at);
	}
	const groups = new Map<Node, T[]>();
	for (const item of fields) {
		const field = el(item);
		const at = field.form ?? final(near.get(field)!);
		groups.set(at, [...(groups.get(at) ?? []), item]);
	}
	return [...groups.values()];
}

/// The forms in the page's `roots` (the document and its open shadow
/// roots, see shadowRoots): visible, usable fields grouped by their
/// `<form>`, or by nearness without one. Sign-in forms first: a field in
/// one of those and in an address form (the e-mail) belongs to the
/// sign-in.
export function detectForms(
	roots: Iterable<Document | ShadowRoot>
): DetectedForm[] {
	const all = [...roots].flatMap((root) => [
		...root.querySelectorAll<Field>('input, select'),
	]);
	const usable = all.filter(
		(el): el is HTMLInputElement =>
			el instanceof HTMLInputElement &&
			!el.disabled &&
			!el.readOnly &&
			(isPassword(el) || isText(el) || isCode(el)) &&
			visible(el)
	);
	const slotted = all
		.filter(
			(el) =>
				!el.disabled &&
				(el instanceof HTMLSelectElement
					? !el.multiple
					: !el.readOnly && WALLET_TYPES.has(el.type))
		)
		.map((el) => [el, slotOf(el)] as const)
		.filter(
			(found): found is [Field, { slot: Slot; strong: boolean }] =>
				!!found[1] && plain(found[0])
		);
	return [
		...group(
			usable,
			(el) => el,
			(fields) => {
				const form = classify(fields as HTMLInputElement[]);
				return !!form?.username && form.kind !== 'username';
			}
		)
			.map(classify)
			.filter((f): f is DetectedForm => f !== null),
		...group(slotted, ([el]) => el).flatMap(wallet),
	];
}
