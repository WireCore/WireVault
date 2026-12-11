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
