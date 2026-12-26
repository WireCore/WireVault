import { uuidv7 } from '@wirevault/client/lib/uuid';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
import { fieldsOf } from '@wirevault/ui/itemText';
import { passkeys, type PasskeyQuery } from '../../modules/autofill/passkeys';
import { allowed, applySaved, targetOf, urlsOf } from './autofill';
import { canEdit } from './editing';
import { lockIfDue, lockVault } from './locking';
import { createNativeBackend } from './nativeCrypto';
import { loadVault, vaultData } from './vaultData';

// Passkeys for the Credential Manager provider (modules/autofill, Android
// 14+), in the extension's field format (docs/CLIENT.md, "Field type
// passkey"); keys are made and used by the Rust core (`passkeyCreate`,
// `passkeySign`). The provider has checked the caller: a page's rpId fits
// its host; an app gets only passkeys of logins that store its
// `androidapp://<package>` (here, and in Kotlin again).

/// A `passkey` field's value.
export type PasskeyValue = {
	credentialId: string;
	rpId: string;
	userHandle: string;
	userName: string;
	userDisplayName: string;
	privateKey: string;
	algorithm: -7;
	signCount: number;
	createdAt: string;
	discoverable: boolean;
};

/// What `passkeyCreate` answers.
export type Made = {
	credentialId: string;
	privateKey: string;
	authenticatorData: string;
	attestationObject: string;
	publicKey: string;
};

export type Passkey = { entry: DecryptedItem; value: PasskeyValue };

/// At most this many passkeys per item (the core's rule).
const MAX_PASSKEYS = 8;

const passkeyFields = (item: ItemJs) =>
	fieldsOf(item).filter((f: FieldJs) => f.type === 'passkey');

/// The vault's passkeys for a call: same rpId, among `ids` if the call lists
/// any, not in the trash; for an app only from logins that store it.
export function passkeysFor(
	items: Iterable<DecryptedItem>,
	call: { rpId: string; ids: string[]; package?: string | null }
): Passkey[] {
	return [...items]
		.filter(
			(e) =>
				!e.deletedAt &&
				(!call.package ||
					allowed(
						{ kind: 'app', package: call.package },
						urlsOf(e.item)
					))
		)
		.flatMap((entry) =>
			passkeyFields(entry.item).map((f) => ({
				entry,
				value: f.value as PasskeyValue,
			}))
		)
		.filter(
			({ value }) =>
				value?.rpId === call.rpId &&
				(!call.ids.length || call.ids.includes(value.credentialId))
		);
}

/// The logins a new passkey of the page `origin` may go into, besides a new
/// one: those that fit the page by the rules of filling, writable, with room
/// for one more passkey.
export function saveTargets(
	items: Iterable<DecryptedItem>,
	access: Parameters<typeof canEdit>[0],
	origin: string,
	readOnly: boolean
) {
	const page = /^(https?):\/\/([^/]+)/.exec(origin);
	const target =
		page &&
		targetOf({
			webDomain: page[2],
			scheme: page[1],
			package: '',
			browser: true,
		});
	if (!target) return [];
	return [...items].filter(
		(e) =>
			!e.deletedAt &&
			e.item.type === 'login' &&
			allowed(target, urlsOf(e.item)) &&
			canEdit(access, e, readOnly) &&
			passkeyFields(e.item).length < MAX_PASSKEYS
	);
}

/// The field value of a new passkey.
export const valueOf = (
	made: Made,
	rpId: string,
	user: { id: string; name: string; displayName: string },
	now = new Date()
): PasskeyValue => ({
	credentialId: made.credentialId,
	rpId,
	userHandle: user.id,
	userName: user.name,
	userDisplayName: user.displayName,
	privateKey: made.privateKey,
	algorithm: -7,
	signCount: 0,
	createdAt: now.toISOString(),
	discoverable: true,
});

/// `item` with the passkey as a new field of its first section.
export const withPasskey = (item: ItemJs, value: PasskeyValue): ItemJs => ({
	...item,
	sections: item.sections.map((s, i) =>
		i
			? s
			: {
					...s,
					fields: [
						...s.fields,
						{
							id: uuidv7(),
							type: 'passkey',
							role: null,
							label: null,
							value,
						},
					],
				}
	),
});

/// `item` without the passkey `credentialId`.
export const withoutPasskey = (item: ItemJs, credentialId: string): ItemJs => ({
	...item,
	sections: item.sections.map((s) => ({
		...s,
		fields: s.fields.filter(
			(f) =>
				f.type !== 'passkey' ||
				(f.value as PasskeyValue | null)?.credentialId !== credentialId
		),
	})),
});

type Writer = Pick<
	ReturnType<typeof useItemsStore>,
	'items' | 'save' | 'create' | 'trash'
>;

/// Saves the new passkey `value` into `into` (a writable login of the page)
/// or a new login in `fresh.vaultId`, through the items store (offline
/// queue), then hands it to the page (`finish`). Refused, gone or failed
/// there, it is taken back, so no passkey the page never got stays behind:
/// the new login goes to the trash, an existing one loses the passkey.
/// Whether the page got it; `finish` throwing throws after the take-back.
export async function savePasskey(
	store: Writer,
	value: PasskeyValue,
	into: DecryptedItem | undefined,
	fresh: {
		vaultId: string | undefined;
		title: string;
		url: string;
		username: string;
	},
	finish: () => boolean
): Promise<boolean> {
	let id: string;
	if (into) {
		id = into.id;
		await store.save(
			{ ...into, item: withPasskey(into.item, value) },
			into.item
		);
	} else {
		if (!fresh.vaultId) throw new Error('VAULT_NOT_FOUND');
		const draft = await store.create('login', fresh.vaultId);
		id = draft.id;
		const item = withPasskey(
			applySaved(draft.item, {
				title: fresh.title,
				url: fresh.url,
				username: fresh.username,
			}),
			value
		);
		await store.save({ ...draft, item }, item);
	}
	let given = false;
	try {
		given = finish();
	} finally {
		if (!given) await takeBack(store, id, !!into, value.credentialId);
	}
	return given;
}

async function takeBack(
	store: Writer,
	id: string,
	existing: boolean,
	credentialId: string
) {
	const saved = store.items.get(id);
	if (!saved) return;
	await (
		existing
			? store.save(
					{
						...saved,
						item: withoutPasskey(saved.item, credentialId),
					},
					saved.item
				)
			: store.trash(id)
	).catch(() => {});
}

/// The service's answer: the passkeys as the system lists them, or null
/// while locked.
export function answerTo(
	query: PasskeyQuery,
	items: Iterable<DecryptedItem>,
	unlocked: boolean
): [string, string, string][] | null {
	if (!unlocked) return null;
	return passkeysFor(items, query).map(({ entry, value }) => [
		value.credentialId,
		value.userName,
		entry.item.title,
	]);
}

let started = false;

/// Once: answers the provider's questions while the app's runtime lives
/// (the items loaded first, as after an unlock).
export function startPasskeys() {
	if (started || !passkeys) return;
	started = true;
	passkeys.addListener('query', (query) => {
		const answer = () =>
			passkeys?.answer(
				query.id,
				answerTo(
					query,
					useItemsStore().items.values(),
					useVaultStore().status === 'unlocked'
				)
			);
		// Away longer than the auto-lock: locked first, so the answer is null.
		// A failed check locks as well and answers nothing (the provider's
		// wait ends without passkeys).
		void lockIfDue().then(
			() => {
				if (
					useVaultStore().status !== 'unlocked' ||
					vaultData.state === 'done'
				)
					return answer();
				void loadVault().then(answer, answer);
			},
			() => lockVault().catch(() => {})
		);
	});
}

const fromB64url = (text: string) => {
	const b64 = text.replaceAll('-', '+').replaceAll('_', '/');
	return Uint8Array.from(
		atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '=')),
		(c) => c.charCodeAt(0)
	);
};

/// A new passkey for `rpId` from the Rust core.
export const makePasskey = (rpId: string) =>
	createNativeBackend()<Made>({ type: 'passkeyCreate', args: [rpId] });

/// The core's assertion of `value` over the client data's hash (base64url).
export const signPasskey = (value: PasskeyValue, clientDataHash: string) =>
	createNativeBackend()<{ authenticatorData: string; signature: string }>({
		type: 'passkeySign',
		args: [value.privateKey, value.rpId, fromB64url(clientDataHash)],
	});
