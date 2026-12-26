import type {
	DecryptedItem,
	SharedInfo,
	VaultInfo,
} from '@wirevault/client/stores/items';
import type { OrgInfo } from '@wirevault/client/stores/orgs';
import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
import { fieldsOf, str } from '@wirevault/ui/itemText';
// The file itself: a bare `punycode` is Node's deprecated built-in there.
import punycode from 'punycode/punycode.js';

// The item view (M-Eintrag, M-Karte, M-SSH, M-Nur-lesen): what a field shows
// and whether the own meta of an item may change.

// Only empty values of these types stay out (as the web app's ItemFields).
const TEXT_LIKE = [
	'text',
	'concealed',
	'url',
	'email',
	'phone',
	'number',
	'multiline',
	'totp',
	'reference',
	'date',
	'monthYear',
	'select',
];

/// The sections with the fields worth showing.
export const shownSections = (item: ItemJs) =>
	item.sections
		.map((s) => ({
			...s,
			fields: s.fields.filter(
				(f) =>
					!TEXT_LIKE.includes(f.type) ||
					(f.value !== '' &&
						f.value !== null &&
						f.value !== undefined)
			),
		}))
		.filter((s) => s.fields.length);

const DOTS = '••••••••••••';

/// What a hidden value shows: a card number its last four digits, a CVV or
/// PIN as many dots as it has characters, everything else twelve dots.
export function masked(field: FieldJs, type: string) {
	const value = str(field);
	if (type === 'card' && field.id === 'number') {
		const digits = value.replace(/\D/g, '');
		return `•••• •••• •••• ${digits.slice(-4)}`;
	}
	if (type === 'card' && ['cvv', 'pin'].includes(field.id))
		return '•'.repeat(Math.min(value.length, DOTS.length));
	return DOTS;
}

/// A date for people: "21.01.2027" (the day as stored, no time zone shift).
export const formatDay = (iso: string, locale: string) => {
	const at = Date.parse(iso);
	return Number.isNaN(at)
		? iso
		: new Date(at).toLocaleDateString(locale, {
				timeZone: 'UTC',
				day: '2-digit',
				month: '2-digit',
				year: 'numeric',
			});
};

/// A month for people: "Februar 2027".
export const formatMonth = (yearMonth: string, locale: string) => {
	const m = /^(\d{4})-(\d{2})$/.exec(yearMonth);
	return m
		? new Date(Date.UTC(+m[1], +m[2] - 1, 1)).toLocaleDateString(locale, {
				timeZone: 'UTC',
				month: 'long',
				year: 'numeric',
			})
		: yearMonth;
};

/// A plain field's text: "02/2027" for a month, a localized day, the lines
/// of an address, `null` for the field types with their own row.
export function plainText(field: FieldJs, locale: string): string | null {
	const value = field.value;
	switch (field.type) {
		case 'monthYear': {
			const m = /^(\d{4})-(\d{2})$/.exec(str(field));
			return m ? `${m[2]}/${m[1]}` : str(field);
		}
		case 'date':
			return formatDay(str(field), locale);
		case 'address': {
			const a = (value ?? {}) as Record<string, string>;
			return [
				a.street,
				[a.postalCode, a.city].filter(Boolean).join(' '),
				a.region,
				a.country,
			]
				.filter(Boolean)
				.join('\n');
		}
		case 'text':
		case 'number':
		case 'email':
		case 'phone':
		case 'select':
		case 'reference':
		case 'url':
			return str(field);
		default:
			return null;
	}
}

/// Only web links open (no `javascript:` from a shared item; a regex match
/// is no address).
export function webLink(field: FieldJs): string | null {
	if (field.type !== 'url' || field.match === 'regex') return null;
	try {
		const url = new URL(str(field));
		return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
	} catch {
		return null;
	}
}

/// The scripts a host label may be written in, each alone (Japanese and
/// Korean mix Han with their own letters); ASCII digits and `-` go with any.
const SCRIPTS = [
	/^[\p{sc=Latin}0-9-]+$/u,
	/^[\p{sc=Greek}0-9-]+$/u,
	/^[\p{sc=Cyrillic}0-9-]+$/u,
	/^[\p{sc=Arabic}0-9-]+$/u,
	/^[\p{sc=Hebrew}0-9-]+$/u,
	/^[\p{sc=Thai}0-9-]+$/u,
	/^[\p{sc=Devanagari}0-9-]+$/u,
	/^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\u30fc0-9-]+$/u,
	/^[\p{sc=Han}\p{sc=Hangul}0-9-]+$/u,
];

/// A host in Unicode only when every label stays in one script, else in its
/// `xn--` form: "аpple.com" with a Cyrillic "а" must not pass for the real
/// site.
function shownHost(hostname: string): string {
	const unicode = punycode.toUnicode(hostname);
	return unicode
		.split('.')
		.every((label) => !label || SCRIPTS.some((s) => s.test(label)))
		? unicode
		: hostname;
}

/// What the item view shows of a field: a web link as its host (the boards'
/// "github.com"), an IDN host in Unicode; opening and copying use the full
/// value.
export function shownText(field: FieldJs, locale: string): string | null {
	const link = webLink(field);
	if (!link) return plainText(field, locale);
	const { hostname, port } = new URL(link);
	return shownHost(hostname) + (port ? `:${port}` : '');
}

/// The other items a field or an SSH key points at: the item a reference
/// names (by id or title), and for an SSH key the servers whose key
/// reference names it.
export function linkedItem(
	field: FieldJs,
	items: Map<string, DecryptedItem>
): DecryptedItem | null {
	if (field.type !== 'reference') return null;
	const ref = str(field).trim();
	if (!ref) return null;
	const live = [...items.values()].filter((e) => !e.deletedAt);
	return (
		live.find((e) => e.id === ref) ??
		live.find((e) => e.item.title === ref) ??
		null
	);
}

export function linkedServers(
	entry: DecryptedItem,
	items: Map<string, DecryptedItem>
): DecryptedItem[] {
	if (entry.item.type !== 'sshKey') return [];
	return [...items.values()].filter(
		(e) =>
			!e.deletedAt &&
			e.item.type === 'server' &&
			fieldsOf(e.item).some(
				(f) =>
					f.type === 'reference' &&
					[entry.id, entry.item.title].includes(str(f).trim())
			)
	);
}

type Access = {
	vaults: VaultInfo[];
	shared: Map<string, SharedInfo>;
};

/// The vault of an item, if it is one of the own (shared items are not).
export const vaultOf = (access: Access, entry: DecryptedItem) =>
	access.vaults.find((v) => v.id === entry.vaultId);

/// Favorite and last use go into the own meta: not while the app only
/// reads (M-Update "Nur lesen"), not for an item shared with me (no meta of
/// mine there), not in a vault WireCloud suspended (M-Nur-lesen).
export function canChangeMeta(
	access: Access,
	entry: DecryptedItem,
	readOnly: boolean
) {
	return (
		!readOnly &&
		!access.shared.has(entry.id) &&
		!!vaultOf(access, entry) &&
		!vaultOf(access, entry)?.suspended
	);
}

export type ReadOnlyNotice = {
	// Until when it stays readable (an org's; the private area has none).
	until: string | null;
	// The suspended org's name; null for the private area.
	org: string | null;
};

/// M-Nur-lesen: an item in a vault WireCloud suspended.
export function readOnlyNotice(
	access: Access,
	orgs: OrgInfo[],
	entry: DecryptedItem
): ReadOnlyNotice | null {
	const vault = vaultOf(access, entry);
	if (!vault?.suspended) return null;
	if (!vault.orgId) return { until: null, org: null };
	const org = orgs.find((o) => o.id === vault.orgId);
	return { until: org?.readOnlyUntil ?? null, org: org?.name ?? null };
}

/// The line under the title: the type (not for a login), the vault and
/// the org, at most two of them ("Infrastruktur, Nordlicht GmbH", "Karte,
/// Buchhaltung").
export function heroLine(
	entry: DecryptedItem,
	typeName: string,
	vaultName: string | null,
	orgName: string | null
) {
	return [entry.item.type === 'login' ? null : typeName, vaultName, orgName]
		.filter(Boolean)
		.slice(0, 2)
		.join(', ');
}

/// Backslash-escapes what the Wi-Fi QR format reserves (as the web app).
const esc = (s: string) => s.replace(/[\\;,:"]/g, '\\$&');

/// The standard Wi-Fi QR payload; an open network (or `security` "nopass")
/// carries no password, as in the web app.
export function wifiPayload(ssid: string, password: string, security: string) {
	const type = security.trim().toUpperCase();
	const open = !password || type === 'NOPASS';
	const kind = open ? 'nopass' : type === 'WEP' ? 'WEP' : 'WPA';
	return `WIFI:T:${kind};S:${esc(ssid)};${open ? '' : `P:${esc(password)};`}H:false;;`;
}
