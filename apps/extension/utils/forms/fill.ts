import { fold } from '@wirevault/ui/itemText';
import type { SlotValues } from '../wallet';
import {
	plain,
	visible,
	type DetectedForm,
	type Field,
	type Slot,
} from './detect';

/// Puts what the background sent into a detected form, as typing would, and
/// never into a field the user cannot see right now (global constraints,
/// "Autofill-Regeln"; Review Focus 2).

/// Through the native setter (a framework that watches the element's own
/// `value` then sees a change it did not make), with the events typing
/// sends.
export function setValue(field: Field, value: string) {
	Reflect.set(
		field instanceof HTMLSelectElement
			? HTMLSelectElement.prototype
			: HTMLInputElement.prototype,
		'value',
		value,
		field
	);
	for (const type of ['input', 'change'])
		field.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
}

/// Usable and shown in the window now: not hidden by CSS or ARIA, not
/// outside the window, and the topmost element at its middle (not clipped
/// away by `clip` or `clip-path`, not covered), apart from `own` (the
/// extension's overlay).
export function fillable(field: Field, own?: Element) {
	if (
		!field.isConnected ||
		field.disabled ||
		(field instanceof HTMLInputElement && field.readOnly)
	)
		return false;
	if (!visible(field)) return false;
	const r = field.getBoundingClientRect();
	const left = Math.max(r.left, 0);
	const top = Math.max(r.top, 0);
	const right = Math.min(r.right, window.innerWidth);
	const bottom = Math.min(r.bottom, window.innerHeight);
	if (right - left < 1 || bottom - top < 1) return false;
	const root = field.getRootNode() as Document | ShadowRoot;
	const hit = root
		.elementsFromPoint((left + right) / 2, (top + bottom) / 2)
		.find((el) => el !== own);
	// A label drawn over its field (floating labels) still counts.
	return (
		!!hit &&
		(hit === field ||
			[...(field.labels ?? [])].some((l) => l.contains(hit)))
	);
}

export type Values = { user?: string; password?: string; code?: string };

/// Fills the form's fields that the values have; how many were filled and
/// how many stayed empty because they are not shown now (below the window,
/// say).
export function fill(form: DetectedForm, values: Values, own?: Element) {
	const pairs: [HTMLInputElement | undefined, string | undefined][] = [
		[form.username, values.user],
		[form.password, values.password],
		[form.code, values.code],
	];
	let filled = 0;
	let missed = 0;
	for (const [field, value] of pairs)
		if (field && value && fillable(field, own)) {
			setValue(field, value);
			filled++;
		} else if (field && value) missed++;
	return { filled, missed };
}

// The month names' first three letters, English and German, folded
// ("mär" is "mar"): an option "Jan", "Januar" or "March".
const MONTHS = ['en', 'de'].map((lang) =>
	Array.from({ length: 12 }, (_, i) =>
		fold(
			new Intl.DateTimeFormat(lang, {
				month: 'long',
				timeZone: 'UTC',
			}).format(Date.UTC(2000, i, 1))
		).slice(0, 3)
	)
);

// The option whose value or text passes `test`; its value.
const option = (select: HTMLSelectElement, test: (text: string) => boolean) =>
	[...select.options].find((o) =>
		[o.value, o.text].some((t) => test(fold(t.trim())))
	)?.value;

// What the page tells about a field's format: placeholder and labels.
const hint = (field: HTMLInputElement) =>
	[
		field.placeholder,
		field.getAttribute('aria-label'),
		...[...(field.labels ?? [])].map((l) => l.textContent),
	].join(' ');

// Whether `value` passes the field's `pattern`, if it has a valid one.
function passes(field: HTMLInputElement, value: string) {
	const pattern = field.getAttribute('pattern');
	if (!pattern) return true;
	try {
		// eslint-disable-next-line security/detect-non-literal-regexp -- the page's own pattern, run like the browser's form check on at most 7 characters
		return new RegExp(`^(?:${pattern})$`, 'v').test(value);
	} catch {
		return true;
	}
}

/// The expiry (`YYYY-MM`, as items keep it) for a field that takes it
/// whole, its month or its year: a select's matching option (month as
/// number or name), else the text in the form the field asks for by
/// placeholder or label ("MM/YY", "MM / JJ", "MM/YYYY", "MMYY"), by
/// `maxlength` and `pattern`; MM/YY if it says nothing. Undefined: no form
/// fits.
export function expiry(
	field: Field,
	slot: 'ccExp' | 'ccExpMonth' | 'ccExpYear',
	value: string
): string | undefined {
	const parts = /^(\d{4})-(\d{2})$/.exec(value);
	if (!parts) return undefined;
	const [, yyyy, mm] = parts;
	const yy = yyyy.slice(2);
	const month = Number(mm);
	if (slot === 'ccExpMonth')
		return field instanceof HTMLSelectElement
			? option(field, (t) => {
					const lead = /^(\d{1,2})(?!\d)/.exec(t);
					return lead
						? Number(lead[1]) === month
						: MONTHS.some((names) =>
								t.startsWith(names[month - 1])
							);
				})
			: mm;
	if (slot === 'ccExpYear') {
		if (field instanceof HTMLSelectElement)
			return option(field, (t) => t === yyyy || t === yy);
		const said = hint(field);
		return !/yyyy|jjjj|aaaa/i.test(said) &&
			(/\b(yy|jj|aa)\b/i.test(said) || field.maxLength === 2)
			? yy
			: yyyy;
	}
	const forms = [
		`${mm}/${yy}`,
		`${mm}/${yyyy}`,
		`${mm}${yy}`,
		`${mm} / ${yy}`,
		`${mm}-${yy}`,
	];
	if (field instanceof HTMLSelectElement)
		return option(field, (t) => forms.includes(t));
	const shape = /mm(\s*[/.-]?\s*)(yyyy|jjjj|aaaa|yy|jj|aa)\b/i.exec(
		hint(field)
	);
	const max = field.maxLength;
	const fit = (f: string) =>
		(max <= 0 || f.length <= max) && passes(field, f);
	const shaped =
		shape && `${mm}${shape[1]}${shape[2].length === 4 ? yyyy : yy}`;
	if (shaped && fit(shaped)) return shaped;
	const fits = forms.filter(fit);
	return fits.find((f) => f.length === max) ?? fits[0];
}

// What goes into a field for `slot`: a select's matching option (by value
// or text, case and accents aside), the card number without spaces, the
// street's first line or the rest.
function slotValue(field: Field, slot: Slot, values: SlotValues) {
	if (slot === 'ccExp' || slot === 'ccExpMonth' || slot === 'ccExpYear')
		return values.ccExp ? expiry(field, slot, values.ccExp) : undefined;
	const lines = (values.street ?? '').split(/\r?\n/);
	const value =
		slot === 'ccNumber'
			? values.ccNumber?.replace(/\s/g, '')
			: slot === 'line1'
				? lines[0]
				: slot === 'line2'
					? lines.slice(1).join(', ')
					: slot === 'street' && field instanceof HTMLInputElement
						? lines.join(', ')
						: // eslint-disable-next-line security/detect-object-injection -- a Slot name
							values[slot];
	if (!value || !(field instanceof HTMLSelectElement)) return value;
	const wanted = fold(value.trim());
	return option(field, (t) => t === wanted);
}

/// Whether a card number or check code may go into `field`: on an https
/// page, in a form that does not send to anything but https (mixed content):
/// neither its `action` nor the `formaction` of a submit button of the form.
/// The attributes, not `form.action`: a field named "action" would stand in
/// for it.
export function secure(field: Field) {
	if (location.protocol !== 'https:') return false;
	const https = (target: string | null) =>
		new URL(target ?? '', document.baseURI).protocol === 'https:';
	try {
		const form = field.form;
		if (!form) return true;
		// Buttons outside the form name it with their `form` attribute.
		const buttons = [
			...(field.getRootNode() as ParentNode).querySelectorAll(
				'[formaction]'
			),
		].filter((b) => (b as HTMLButtonElement).form === form);
		return (
			https(form.getAttribute('action')) &&
			buttons.every((b) => https(b.getAttribute('formaction')))
		);
	} catch {
		return false;
	}
}

/// Fills a card or address form's fields that the values have, never a card
/// number or check code where it is not secure (the background sends none
/// to an http page either), never into a tiny or faint field (plain); how
/// many were filled and how many stayed empty because they are not shown
/// now.
export function fillSlots(
	form: DetectedForm,
	values: SlotValues,
	own?: Element
) {
	let filled = 0;
	let missed = 0;
	for (const [slot, field] of Object.entries(form.fields ?? {}) as [
		Slot,
		Field,
	][]) {
		if ((slot === 'ccNumber' || slot === 'ccCsc') && !secure(field))
			continue;
		const value = slotValue(field, slot, values);
		if (!value) continue;
		if (fillable(field, own) && plain(field)) {
			setValue(field, value);
			filled++;
		} else missed++;
	}
	return { filled, missed };
}
