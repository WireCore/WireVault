import type { InjectionKey } from 'vue';
import type { FieldJs } from '@wirevault/core-wasm';

/// The types a user can add to an item. `file` and `passkey` are left out:
/// this client cannot create them (it keeps them; a passkey can be removed).
export const FIELD_TYPES = [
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
	'boolean',
	'select',
	'address',
	'sshKey',
] as const;

/// What the core puts into a new field of `type`.
export function emptyValue(type: string): unknown {
	switch (type) {
		case 'boolean':
			return false;
		case 'address':
			return {
				street: '',
				city: '',
				postalCode: '',
				region: '',
				country: '',
			};
		case 'sshKey':
			return {
				privateKey: null,
				publicKey: '',
				fingerprint: '',
				keyType: '',
				comment: '',
			};
		default:
			return '';
	}
}

export const isEditable = (field: FieldJs) =>
	(FIELD_TYPES as readonly string[]).includes(field.type);

// Short fields share a row in the editor's six columns, as in the boards
// (Karte-neu, Identitaet-neu, API-neu, Lizenz-neu). Literal class names, so
// Tailwind finds them.
const HALF = 'col-span-6 sm:col-span-3';
const THIRD = 'col-span-6 sm:col-span-2';
const SPANS: Record<string, string> = {
	'card.expiry': THIRD,
	'card.cvv': THIRD,
	'card.pin': THIRD,
	'identity.firstName': HALF,
	'identity.lastName': HALF,
	'identity.email': HALF,
	'identity.phone': HALF,
	'identity.birthDate': HALF,
	'identity.company': HALF,
	'apiCredential.url': HALF,
	'apiCredential.expires': HALF,
	'server.host': 'col-span-6 sm:col-span-4',
	'server.port': THIRD,
	'database.host': 'col-span-6 sm:col-span-4',
	'database.port': THIRD,
	'license.licensedTo': HALF,
	'license.validUntil': HALF,
	'certificate.validUntil': HALF,
};
const SHORT_TYPES = ['date', 'monthYear', 'number', 'select'];

/// The grid cell of `field` in an item of `itemType`.
export const fieldSpan = (itemType: string, field: FieldJs) =>
	SPANS[`${itemType}.${field.id}`] ??
	(SHORT_TYPES.includes(field.type) ? HALF : 'col-span-6');

/// What a field still has to take over before a save (a pasted SSH key):
/// each resolves to false if that failed. The editor provides the set.
export const PENDING_INPUT: InjectionKey<Set<() => Promise<boolean>>> =
	Symbol('pendingInput');
