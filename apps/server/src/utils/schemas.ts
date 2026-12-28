/// Shared JSON-schema pieces for the vault, item and folder routes.

const base64url = '[A-Za-z0-9_-]+';

export const id = {
	type: 'string',
	pattern:
		'^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
};

/// A random id (UUIDv4): Sends, requests and submissions, whose ids are in
/// public links.
export const id4 = {
	type: 'string',
	pattern:
		'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
};

export const idParams = {
	type: 'object',
	required: ['id'],
	properties: { id },
};

/// A vault's picture: a data URL of at most 16 000 characters, sealed.
export const MAX_SEALED_ICON = 22_000;

/// A vault's sealed folder tree (384 KiB, the limit of the core).
export const MAX_SEALED_FOLDERS = 393_216;

/// Symmetric envelope `wv1.xc20p.<nonce>.<ciphertext>`.
export const sealed = (maxLength: number) => ({
	type: 'string',
	maxLength,
	pattern: `^wv1\\.xc20p\\.${base64url}\\.${base64url}$`,
});

/// Vault key wrapped for a user: `wv1.x25519-xc20p.<epk>.<nonce>.<ciphertext>`.
export const wrapped = {
	type: 'string',
	maxLength: 512,
	pattern: `^wv1\\.x25519-xc20p\\.${base64url}\\.${base64url}\\.${base64url}$`,
};

/// A key wrapped from a sender (item grants):
/// `wv1.x25519a-xc20p.<epk>.<nonce>.<ciphertext>`.
export const wrappedFrom = {
	type: 'string',
	maxLength: 512,
	pattern: `^wv1\\.x25519a-xc20p\\.${base64url}\\.${base64url}\\.${base64url}$`,
};

/// A private key wrapped under a secret (password, recovery code): the wire
/// wrap of `KeyService`.
export const wrap = {
	type: 'object',
	required: ['kdfSalt', 'kdfParams', 'envelope'],
	additionalProperties: false,
	properties: {
		kdfSalt: { type: 'string', maxLength: 64 },
		kdfParams: {
			type: 'object',
			required: ['m', 't', 'p'],
			additionalProperties: false,
			properties: {
				m: { type: 'integer' },
				t: { type: 'integer' },
				p: { type: 'integer' },
			},
		},
		envelope: {
			type: 'string',
			maxLength: 512,
			pattern: '^wv1\\.xc20p\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$',
		},
	},
};

export const version = { type: 'integer', minimum: 1, maximum: 1_000_000 };

export const ITEM_DATA_MAX = 270_000;
export const ITEM_BODY_LIMIT = 300 * 1024;
