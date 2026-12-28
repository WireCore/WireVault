import { uuidv7 } from '@wirevault/client/lib/uuid';
import { canWrite } from '@wirevault/client/model';
import type {
	DecryptedItem,
	SavedItem,
	SharedInfo,
	VaultInfo,
} from '@wirevault/client/stores/items';
import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
import type { Account } from './connection';

// Editing on the phone (M-Neu, M-Bearbeiten, M-Verlauf, M-Konflikt): what
// may change, new fields, the history's differences and the names of a
// merge's conflicts.

/// The built-in types, in the web app's order (`@wirevault/ui/itemTypes`).
export const BUILTIN_TYPES = [
	'login',
	'note',
	'card',
	'identity',
	'sshKey',
	'apiCredential',
	'server',
	'database',
	'wifi',
	'license',
	'certificate',
	'kubeconfig',
];

/// What "Feld hinzufügen" offers: the web app's field types without those
/// that need an editor of their own here (a choice list, a reference, an
/// SSH key; Merkliste).
export const FIELD_TYPES = [
	'text',
	'concealed',
	'url',
	'email',
	'phone',
	'number',
	'multiline',
	'totp',
	'date',
	'monthYear',
	'boolean',
	'address',
] as const;

/// What the core puts into a new field of `type` (the web app's
/// `editorModel.ts`).
export function emptyValue(type: string): unknown {
	if (type === 'boolean') return false;
	if (type === 'address')
		return {
			street: '',
			city: '',
			postalCode: '',
			region: '',
			country: '',
		};
	return '';
}

export const newField = (type: string, label: string): FieldJs => ({
	id: uuidv7(),
	type,
	role: null,
	label,
	value: emptyValue(type),
});

type Access = { vaults: VaultInfo[]; shared: Map<string, SharedInfo> };

/// An item may change: shared with me to write, or in an own vault with
/// `write` or `manage` that WireCloud did not suspend; never while the app
/// only reads (M-Update "Nur lesen").
export const canEdit = (
	access: Access,
	entry: Pick<DecryptedItem, 'id' | 'vaultId'>,
	readOnly: boolean
) =>
	!readOnly &&
	(access.shared.get(entry.id)?.role === 'write' ||
		canWrite(access.vaults, entry.vaultId));

/// The vaults a new item can go to.
export const writableVaults = (vaults: VaultInfo[]) =>
	vaults.filter((v) => canWrite(vaults, v.id));

const TOTP_URI = /^otpauth:\/\/totp\//i;

/// A scanned QR code as a TOTP secret: an otpauth://totp/ link (the core
/// wants the prefix in lower case) or a Base32 secret of 16 characters or
/// more; null for anything else (never arbitrary QR text).
export function totpFromQr(text: string) {
	const found = text.trim();
	if (TOTP_URI.test(found)) return found.replace(TOTP_URI, 'otpauth://totp/');
	return /^[A-Z2-7]{16,}=*$/i.test(found.replace(/ /g, '')) ? found : null;
}

/// The issuer and account of an otpauth link, for a new login from a QR
/// code ("QR-Code scannen" in M-Typauswahl).
export function totpLabel(uri: string) {
	try {
		const url = new URL(uri);
		const label = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
		const [first, ...rest] = label.split(':');
		const account = rest.length ? rest.join(':').trim() : first.trim();
		const issuer =
			url.searchParams.get('issuer')?.trim() ||
			(rest.length ? first.trim() : '');
		return { issuer, account };
	} catch {
		return { issuer: '', account: '' };
	}
}

const fields = (item: ItemJs) => item.sections.flatMap((s) => s.fields);
const titleField = (item: ItemJs): FieldJs => ({
	id: 'title',
	type: 'text',
	role: null,
	label: null,
	value: item.title,
});
const json = (v: unknown) => JSON.stringify(v ?? null);

export type VersionDiff = {
	id: string;
	// The version's field; the current one's when the version lacks it.
	field: FieldJs;
	kind: 'changed' | 'added' | 'removed';
};

/// M-Verlauf "In Version N anders": the fields whose value differs between
/// `version` and `current` (the title first), those only the version has,
/// and those only the current item has.
export function versionDiff(version: ItemJs, current: ItemJs): VersionDiff[] {
	const now = new Map(
		[titleField(current), ...fields(current)].map((f) => [f.id, f])
	);
	const then = [titleField(version), ...fields(version)];
	const out: VersionDiff[] = [];
	for (const field of then) {
		const c = now.get(field.id);
		if (!c) out.push({ id: field.id, field, kind: 'added' });
		else if (json(c.value) !== json(field.value))
			out.push({ id: field.id, field, kind: 'changed' });
	}
	const old = new Set(then.map((f) => f.id));
	for (const [id, field] of now)
		if (!old.has(id)) out.push({ id, field, kind: 'removed' });
	return out;
}

/// What a conflict entry (`title`, `type`, a section or a field id) is
/// called in `item` (M-Konflikt's list); `fieldLabel` and `sectionLabel`
/// name the item's own fields and sections.
export function conflictName(
	item: ItemJs,
	id: string,
	names: {
		title: string;
		type: string;
		fieldLabel: (f: FieldJs) => string;
		sectionLabel: (s: ItemJs['sections'][number]) => string;
	}
) {
	if (id === 'title') return names.title;
	if (id === 'type') return names.type;
	for (const s of item.sections) {
		if (s.id === id) return names.sectionLabel(s) || id;
		const f = s.fields.find((x) => x.id === id);
		if (f) return names.fieldLabel(f);
	}
	return id;
}

/// The folder `chosen` in the editor (null: none, undefined: not chosen),
/// as it stands now. `counts`: as a change of the entry; `sent`: with a
/// save, nothing offline, as places never wait for the server. A choice
/// deleted elsewhere leaves an entry in its `own` vault where it lies; a new
/// one, or one that changes its vault, goes to the top level.
export function folderChoice(
	chosen: string | null | undefined,
	folders: { id: string }[],
	{ own, isNew, off }: { own: boolean; isNew: boolean; off: boolean }
) {
	const gone = !!chosen && !folders.some((f) => f.id === chosen);
	const now = gone ? (own && !isNew ? undefined : null) : chosen;
	return {
		counts: off && isNew ? undefined : now,
		sent: off ? undefined : now,
	};
}

type Writer = {
	items: Map<string, DecryptedItem>;
	placeOf: (id: string) => string | null;
	save: (draft: DecryptedItem, base: ItemJs) => Promise<SavedItem>;
	moveToVault: (
		id: string,
		vaultId: string,
		folderId: string | null
	) => Promise<void>;
	placeItem: (id: string, folderId: string | null) => Promise<void>;
};

/// Saves `item` as a change of `entry` (a new one always, an existing one
/// only if it changed), then moves it to `vaultId`, then into `folderId` of
/// it (null: the top level; undefined: not chosen, a move puts it at the top
/// level). `stored` gets the saved item before the move, and again when it
/// moved but its place was not stored: after a failure the editor stands on
/// it, and a second save sends only what is missing. `MOVE_PLACE_FAILED`:
/// all is saved but the folder.
export async function saveAndMove(
	store: Writer,
	entry: DecryptedItem,
	item: ItemJs,
	vaultId: string,
	folderId: string | null | undefined,
	stored: (saved: SavedItem) => void
): Promise<SavedItem> {
	const isNew = entry.revision === 0;
	const saved =
		isNew || JSON.stringify(item) !== JSON.stringify(entry.item)
			? await store.save(
					{
						...entry,
						vaultId: isNew ? vaultId : entry.vaultId,
						item,
					},
					entry.item
				)
			: entry;
	stored(saved);
	if (saved.vaultId !== vaultId)
		await store
			.moveToVault(saved.id, vaultId, folderId ?? null)
			.catch((error: Error) => {
				if (error.message === 'MOVE_PLACE_FAILED')
					stored({ ...saved, ...store.items.get(saved.id) });
				throw error;
			});
	else if (folderId !== undefined && folderId !== store.placeOf(saved.id))
		await store.placeItem(saved.id, folderId).catch((cause: unknown) => {
			throw new Error('MOVE_PLACE_FAILED', { cause });
		});
	return saved;
}

/// An edit whose save met the session's end (401): the vault locks and the
/// app goes to connecting. Kept in memory only (never on disk), at most 10
/// minutes, for the editor after the same account connected and unlocked;
/// disconnecting or another account drops it (`dropDraft`).
export type KeptDraft = {
	account: Account;
	entry: DecryptedItem;
	item: ItemJs;
	vaultId: string;
	// The folder chosen in it, if any was.
	folderId?: string | null;
};
const KEEP_MS = 10 * 60_000;
let kept: (KeptDraft & { at: number }) | null = null;

export const keepDraft = (draft: KeptDraft) =>
	void (kept = { ...draft, at: Date.now() });

/// The kept draft if it is `account`'s and fresh; any other goes.
export function draftFor(account: Account | null): KeptDraft | null {
	if (
		kept &&
		(kept.account.server !== account?.server ||
			kept.account.userId !== account?.userId ||
			Date.now() - kept.at > KEEP_MS)
	)
		kept = null;
	return kept;
}

/// Disconnecting or another account: the kept draft goes at once.
export const dropDraft = () => void (kept = null);

/// `draftFor`, once.
export function takeDraft(account: Account | null) {
	const draft = draftFor(account);
	kept = null;
	return draft;
}
