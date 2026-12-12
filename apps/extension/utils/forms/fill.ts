import { visible, type DetectedForm } from './detect';

/// Puts what the background sent into a detected form, as typing would, and
/// never into a field the user cannot see right now (global constraints,
/// "Autofill-Regeln"; Review Focus 2).

/// Through the native setter (a framework that watches the element's own
/// `value` then sees a change it did not make), with the events typing
/// sends.
export function setValue(field: HTMLInputElement, value: string) {
	Reflect.set(HTMLInputElement.prototype, 'value', value, field);
	for (const type of ['input', 'change'])
		field.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
}

/// Usable and shown in the window now: not hidden by CSS or ARIA, not
/// outside the window, and the topmost element at its middle (not clipped
/// away by `clip` or `clip-path`, not covered), apart from `own` (the
/// extension's overlay).
export function fillable(field: HTMLInputElement, own?: Element) {
	if (!field.isConnected || field.disabled || field.readOnly) return false;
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
