import type { DecryptedItem, Meta } from '@wirevault/client/stores/items';
import { fieldsOf, str, subtitle } from '@wirevault/ui/itemText';
import { ownFrame, type Candidate, type Checks } from './candidates';
import type { Slot } from './forms/detect';

/// Background: which payment cards and addresses a frame's card or address
/// form is offered, and what filling one puts in (global constraints,
/// "Karten und Adressen im Autofill"). They are not bound to a site: every
/// card (`card` entries) or address (`identity` entries) of the user, most
/// recently used first; never in a foreign frame, and cards only where every
/// page is https.

export type WalletKind = 'card' | 'address';
export const isWalletKind = (kind: unknown): kind is WalletKind =>
	kind === 'card' || kind === 'address';
/// The values of a form's fields (utils/forms/fill.ts), by what they take;
/// the expiry as the core keeps it (`YYYY-MM`).
export type SlotValues = Partial<Record<Slot, string>>;

const https = (page: string) => new URL(page).protocol === 'https:';

// Whether a frame (its pages from pagesOf, the frame's first) may get
// entries of `kind` at all.
async function allowed(kind: WalletKind, pages: string[], check: Checks) {
	if (!(await ownFrame(pages, check))) return false;
	return kind === 'address' || pages.every(https);
}

/// The entries of `kind` for a frame, the last used first. An address on an
/// http page asks first ('http'), as an https login there does.
export async function walletCandidates(
	items: Iterable<DecryptedItem>,
	metas: Map<string, Meta>,
	kind: WalletKind,
	pages: string[],
	check: Checks
): Promise<Candidate[]> {
	if (!(await allowed(kind, pages, check))) return [];
	const insecure = !pages.every(https);
	const used = (e: DecryptedItem) => metas.get(e.id)?.lastUsedAt ?? '';
	return [...items]
		.filter(
			(e) =>
				!e.deletedAt &&
				e.item.type === (kind === 'card' ? 'card' : 'identity')
		)
		.sort(
			(a, b) =>
				used(b).localeCompare(used(a)) ||
				a.item.title.localeCompare(b.item.title)
		)
		.map((e) => ({
			id: e.id,
			title: e.item.title,
			user: subtitle(e.item),
			downgrade: insecure && 'http',
		}));
}

/// What filling entry `id` puts into the frame, only if it is one of the
/// frame's candidates by the same rules: an id from the page alone gets
/// nothing.
export async function walletValues(
	items: Map<string, DecryptedItem>,
	metas: Map<string, Meta>,
	kind: WalletKind,
	id: unknown,
	pages: string[],
	check: Checks
): Promise<SlotValues | null> {
	const entry = typeof id === 'string' ? items.get(id) : undefined;
	if (
		!entry ||
		!(await walletCandidates([entry], metas, kind, pages, check)).length
	)
		return null;
	const fields = fieldsOf(entry.item);
	const field = (name: string) => fields.find((f) => f.id === name);
	const text = (name: string) => str(field(name));
	if (kind === 'card')
		return {
			ccName: text('cardholder'),
			ccNumber: text('number'),
			ccExp: text('expiry'),
			ccCsc: text('cvv'),
		};
	const address = new Map(Object.entries(field('address')?.value ?? {}));
	const part = (name: string) => {
		const value: unknown = address.get(name);
		return typeof value === 'string' ? value : '';
	};
	return {
		name: [text('firstName'), text('lastName')].filter(Boolean).join(' '),
		givenName: text('firstName'),
		familyName: text('lastName'),
		organization: text('company'),
		email: text('email'),
		tel: text('phone'),
		street: part('street'),
		postalCode: part('postalCode'),
		city: part('city'),
		region: part('region'),
		country: part('country'),
	};
}

// The value each slot comes from: month and year from the expiry, the
// street lines from the street.
const SOURCE = new Map<unknown, Slot>([
	['ccExpMonth', 'ccExp'],
	['ccExpYear', 'ccExp'],
	['line1', 'street'],
	['line2', 'street'],
]);

/// Only what a form's slots take (`slots` as the page's script sends them;
/// anything else counts for nothing).
export function forSlots(values: SlotValues, slots: unknown): SlotValues {
	if (!Array.isArray(slots)) return {};
	const wanted = new Set(slots.map((s: unknown) => SOURCE.get(s) ?? s));
	return Object.fromEntries(
		Object.entries(values).filter(([slot]) => wanted.has(slot))
	);
}
