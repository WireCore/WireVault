import {
	Alert,
	Button,
	Drawer,
	Spinner,
	Text,
	confirm,
} from '@wirecore/wirelayer-native';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { changeType as asType } from '@wirevault/client/lib/changeType';
import { ApiError, errorCode } from '@wirevault/client/lib/errors';
import { pathOptions } from '@wirevault/client/lib/tree';
import { uuidv7 } from '@wirevault/client/lib/uuid';
import { targetVault } from '@wirevault/client/model';
import { useDataStore } from '@wirevault/client/stores/data';
import { useHealthStore } from '@wirevault/client/stores/health';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
import {
	router,
	useFocusEffect,
	useLocalSearchParams,
	usePreventRemove,
} from 'expo-router';
import { Plus, Trash2 } from 'lucide-react-native';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { autofill } from '../../../modules/autofill';
import {
	Choice,
	FieldEditor,
	errorText,
} from '../../components/edit/FieldEditor';
import { ChoiceBox, TextBox } from '../../components/edit/TextBox';
import { NameSheet, OptionSheet } from '../../components/vault/NameSheet';
import { t, useLocale, type TextKey } from '../../i18n';
import { applySaved } from '../../lib/autofill';
import { compat } from '../../lib/compat';
import { accountOf } from '../../lib/connection';
import {
	FIELD_TYPES,
	canEdit,
	conflictName,
	folderChoice,
	keepDraft,
	newField,
	saveAndMove,
	takeDraft,
	totpLabel,
	writableVaults,
} from '../../lib/editing';
import { offline } from '../../lib/offline';
import { takePending } from '../../lib/pendingInput';
import { canArrange, type NodeEdit } from '../../lib/places';
import { scanned, scannedTotp } from '../../lib/scanned';
import { useStore, useStoreVersion } from '../../lib/storeBridge';
import { typeGroups } from '../../lib/typeChoices';
import { typeText } from '../../lib/typeText';
import { selectLists } from '../../lib/vaultData';

const selectReadOnly = (c: typeof compat) => c.readOnly;
const selectOffline = (o: typeof offline) => o.on;
// The folder sheet's row for a new one; no folder has this id.
const NEW_FOLDER = 'new';
// A JSON round trip: plain objects for the core, no `undefined`.
const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

type Params = {
	id?: string;
	type?: string;
	vault?: string;
	folder?: string;
	scanned?: string;
	saved?: string;
	restored?: string;
};

/// M-Neu (`type`, from M-Typauswahl) and M-Bearbeiten (`id`): title, type,
/// vault, folder and the fields; saving goes through the client (offline it
/// waits in the queue), a merge with conflicts opens M-Konflikt.
export default function EditItem() {
	const locale = useLocale();
	const params = useLocalSearchParams<Params>();
	const { top, bottom } = useSafeAreaInsets();
	const items = useItemsStore();
	const data = useDataStore();
	useStoreVersion(items, selectLists);
	const readOnly = useStore(compat, selectReadOnly);
	const off = useStore(offline, selectOffline);
	// The item as the editor opened (revision 0 for a new one): the merge's
	// base.
	const [entry, setEntry] = useState<DecryptedItem | null>(null);
	const [draft, setDraft] = useState<ItemJs | null>(null);
	const [vaultId, setVaultId] = useState('');
	// The chosen folder of that vault, null for none; undefined: not chosen,
	// the item stays where it lies.
	const [chosen, setChosen] = useState<string | null>();
	const [newFolder, setNewFolder] = useState<NodeEdit | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [missing, setMissing] = useState<string[]>([]);
	const [sheet, setSheet] = useState<
		'type' | 'vault' | 'folder' | 'field' | null
	>(null);
	const start = useRef('');
	// Saved or discarded: the screen may go without asking.
	const [leaving, setLeaving] = useState(false);
	const scanFor = useRef<string | null>(null);
	const isNew = !params.id;

	useEffect(() => {
		void (async () => {
			try {
				// An edit whose save met the session's end, back after
				// connecting again (the layout opens it).
				const kept = params.restored ? takeDraft(accountOf()) : null;
				if (kept) {
					start.current = JSON.stringify(kept.entry.item);
					setEntry(kept.entry);
					setVaultId(kept.vaultId);
					setChosen(kept.folderId);
					setDraft(kept.item);
					return;
				}
				if (params.id) {
					const found = items.items.get(params.id);
					if (!found) return router.back();
					// With a readable template the editor starts from the
					// item brought up to it (as the web app).
					const template = data.templateFor(
						found.item.type,
						found.vaultId
					);
					const item = template
						? await cryptoApi
								.reconcileItem(
									plain(found.item),
									plain(template)
								)
								.catch(() => plain(found.item))
						: plain(found.item);
					start.current = JSON.stringify(item);
					setEntry(found);
					setVaultId(found.vaultId);
					setDraft(item);
					return;
				}
				const type = params.type ?? 'login';
				const target = targetVault(items.vaults, params.vault);
				const created = await items.create(type, target);
				const item = plain(created.item);
				start.current = JSON.stringify(item);
				// A login from a scanned QR code: its secret, issuer and
				// account.
				const secret = params.scanned ? scannedTotp() : null;
				if (secret) {
					const { issuer, account } = totpLabel(secret);
					item.title = issuer;
					for (const f of item.sections.flatMap((s) => s.fields)) {
						if (f.type === 'totp' && !f.value) f.value = secret;
						if (f.id === 'username' && !f.value) f.value = account;
					}
				}
				// A login the autofill service handed over (in memory, once).
				const saved = params.saved ? autofill?.takeSaved() : null;
				if (saved) applySaved(item, saved);
				setEntry(created);
				setVaultId(created.vaultId);
				if (target === params.vault) setChosen(params.folder);
				setDraft(item);
			} catch (e) {
				setError(errorText(e));
			}
		})();
		// Once, when the screen opens.
	}, []);

	// Back from the scanner: its secret into the field that asked.
	useFocusEffect(
		useCallback(() => {
			const id = scanFor.current;
			scanFor.current = null;
			scanned.wanted = false;
			const secret = id ? scannedTotp() : null;
			if (id && secret)
				setDraft(
					(d) =>
						d && withField(d, id, (f) => ({ ...f, value: secret }))
				);
		}, [])
	);

	const folders = items.vaults.find((v) => v.id === vaultId)?.folders ?? [];
	const { counts: folderId, sent: sentFolder } = folderChoice(
		chosen,
		folders,
		{
			own: vaultId === entry?.vaultId,
			isNew: entry?.revision === 0,
			off,
		}
	);
	const place =
		entry && vaultId === entry.vaultId ? items.placeOf(entry.id) : null;
	const shownFolder = folderId === undefined ? place : folderId;
	// A new item starts in the folder the list showed.
	const startFolder =
		(entry?.revision === 0 &&
			vaultId === params.vault &&
			folders.find((f) => f.id === params.folder)?.id) ||
		place;
	// Leaving with changes asks first (Abbrechen and the back button).
	const dirty =
		!!draft &&
		(JSON.stringify(draft) !== start.current ||
			(folderId !== undefined && folderId !== startFolder));
	const allowLeave = usePreventRemove(dirty && !leaving, ({ repeat }) => {
		void confirm({
			title: t('edit.discardTitle'),
			description: t('edit.discardText'),
			confirmLabel: t('edit.discard'),
			cancelLabel: t('edit.keepEditing'),
			status: 'danger',
		}).then((yes) => {
			if (!yes) return;
			setLeaving(true);
			repeat();
		});
	});
	const leave = () => {
		setLeaving(true);
		allowLeave();
	};

	if (!draft || !entry)
		return (
			<View
				className="flex-1 items-center justify-center bg-bg"
				style={{ paddingTop: top }}
			>
				{error ? (
					<Alert status="danger" variant="simple">
						{error}
					</Alert>
				) : (
					<Spinner />
				)}
			</View>
		);

	const writable = canEdit(items, entry, readOnly);
	const { typeName, fieldLabel, sectionLabel } = typeText(
		draft.type,
		vaultId,
		locale
	);
	const template = data.templateFor(draft.type, vaultId);
	const fromTemplate = (id: string) =>
		!!template?.sections.some(
			(s) => s.id === id || s.fields.some((f) => f.id === id)
		);
	const vaultName = (id: string) =>
		items.vaults.find((v) => v.id === id)?.name ?? '';
	// A move keeps an item with its org: shares and collections stay valid.
	const orgOf = (id: string) =>
		items.vaults.find((v) => v.id === id)?.orgId ?? null;
	const vaults = writableVaults(items.vaults).filter(
		(v) =>
			(isNew || orgOf(v.id) === orgOf(entry.vaultId)) &&
			(!draft.type.startsWith('t:') ||
				!!data.templateFor(draft.type, v.id))
	);
	const shared = items.shared.has(entry.id);
	const arrange =
		writable && !shared && canArrange(items, vaultId, readOnly, false);
	const folderOptions = [
		{ value: '', label: t('organize.noFolder') },
		...pathOptions(folders),
	];

	const update = (change: (item: ItemJs) => void) =>
		setDraft((d) => {
			if (!d) return d;
			const next = plain(d);
			change(next);
			return next;
		});

	async function changeType(type: string) {
		setSheet(null);
		setError('');
		const def = data.templateFor(type, vaultId);
		try {
			const { item: next, lost } = await asType(
				plain(draft!),
				def
					? { templateId: type.slice(2), template: plain(def) }
					: { builtin: type }
			);
			// Values the new type has no field for go only with consent.
			if (
				lost.length &&
				!(await confirm({
					title: t('edit.typeLossTitle'),
					description: t('edit.typeLossText', {
						type: typeText(type, vaultId, locale).typeName,
						fields: lost.map(fieldLabel).join(', '),
					}),
					confirmLabel: t('edit.typeLossConfirm'),
					cancelLabel: t('edit.cancel'),
					status: 'danger',
				}))
			)
				return;
			setMissing([]);
			setDraft(next);
		} catch (e) {
			setError(errorText(e));
		}
	}

	function addField(type: string) {
		setSheet(null);
		update((item) => {
			if (!item.sections.length)
				item.sections.push({ id: 'fields', label: null, fields: [] });
			item.sections
				.at(-1)!
				.fields.push(
					newField(type, t(`edit.fieldTypes.${type}` as TextKey))
				);
		});
	}

	const nameOf = (id: string) =>
		conflictName(draft, id, {
			title: t('edit.name'),
			type: t('edit.type'),
			fieldLabel,
			sectionLabel,
		});

	async function save() {
		if (!writable || busy) return;
		// The item as last stored: the base of a kept draft.
		let current: DecryptedItem | undefined;
		setBusy(true);
		setError('');
		const item = plain(draft!);
		try {
			if (!(await takePending(item))) {
				setError(t('edit.sshPending'));
				return;
			}
			const gaps = template
				? await cryptoApi.missingRequired(item, plain(template))
				: [];
			setMissing(gaps);
			if (gaps.length) {
				setError(
					t('edit.requiredMissing', {
						fields: gaps.map(nameOf).join(', '),
					})
				);
				return;
			}
			// The core checks the limits first: nothing goes out for an item
			// that is too large or invalid.
			await cryptoApi.validateItem(item);
			const base = entry!.item;
			current = entry!;
			let moved = false;
			const saved = await saveAndMove(
				items,
				entry!,
				item,
				vaultId,
				sentFolder,
				(s) => {
					current = s;
					setEntry(s);
					// Told again when only its place failed: what was typed
					// during the move stays.
					const before = moved ? start.current : null;
					moved = true;
					setDraft((d) =>
						before !== null && JSON.stringify(d) !== before
							? d
							: plain(s.item)
					);
					start.current = JSON.stringify(s.item);
				}
			);
			void useHealthStore().checkSaved(saved.id, saved.item, base);
			if (saved.conflicts?.length)
				items.conflicts.set(saved.id, saved.conflicts);
			// Offline the choice was not sent: said, and kept for later.
			if (
				sentFolder === undefined &&
				folderId !== undefined &&
				folderId !== items.placeOf(saved.id)
			)
				throw new Error('MOVE_PLACE_FAILED');
			leave();
			if (saved.conflicts?.length) {
				router.replace(`/conflict/${saved.id}`);
			} else if (isNew) router.replace(`/item/${saved.id}`);
			else router.back();
		} catch (e) {
			// The session ended: the vault locks and this screen goes; the
			// edit waits for the same account's next unlock.
			const account = accountOf();
			const reason = (e as Error).cause ?? e;
			if (
				reason instanceof ApiError &&
				reason.status === 401 &&
				account &&
				current
			)
				keepDraft({
					account,
					entry: current,
					item,
					vaultId,
					folderId,
				});
			setError(
				errorCode(e) === 'S-CF'
					? t('edit.changedElsewhere')
					: errorText(e)
			);
		} finally {
			setBusy(false);
		}
	}

	async function trash() {
		const yes = await confirm({
			title: t('edit.trashTitle'),
			confirmLabel: t('edit.trashConfirm'),
			cancelLabel: t('edit.cancel'),
			status: 'danger',
		});
		if (!yes) return;
		// The item screen below leaves on its own once the item is trashed.
		leave();
		try {
			await items.trash(entry!.id);
			router.dismissTo('/vault');
		} catch (e) {
			setLeaving(false);
			setError(errorText(e));
		}
	}

	return (
		<View className="flex-1 bg-bg">
			<View
				className="flex-row items-center gap-1 px-2 pb-2"
				style={{ paddingTop: top + 6 }}
			>
				<Button
					variant="text"
					onPress={() => router.back()}
					testID="edit-cancel"
				>
					{t('edit.cancel')}
				</Button>
				<Text
					role="heading"
					className="flex-1 text-center font-sans-semibold text-[17px]"
				>
					{isNew ? t('new.title') : t('edit.title')}
				</Text>
				<Button
					onPress={() => void save()}
					loading={busy}
					disabled={!writable}
					testID="edit-save"
				>
					{t('edit.save')}
				</Button>
			</View>
			<ScrollView
				contentContainerClassName="gap-4 px-4 pt-2"
				contentContainerStyle={{ paddingBottom: bottom + 24 }}
				keyboardShouldPersistTaps="handled"
				testID="item-editor"
			>
				{!!error && (
					<Alert status="danger" variant="simple" testID="edit-error">
						{error}
					</Alert>
				)}
				<TextBox
					label={t('edit.name')}
					value={draft.title}
					onChangeText={(title) =>
						update((d) => void (d.title = title))
					}
					placeholder={isNew ? t('edit.namePlaceholder') : undefined}
					invalid={missing.includes('title')}
					testID="edit-title"
				/>
				<View className="flex-row gap-3">
					<ChoiceBox
						label={t('edit.type')}
						value={typeName}
						onPress={() => setSheet('type')}
						testID="edit-type"
					/>
					<ChoiceBox
						label={t('edit.vault')}
						value={shared ? t('vault.shared') : vaultName(vaultId)}
						disabled={shared || vaults.length < 2}
						onPress={() => setSheet('vault')}
						testID="edit-vault"
					/>
				</View>
				{arrange && (
					<View className="gap-1.5">
						<View className="flex-row">
							<ChoiceBox
								label={t('organize.folder')}
								value={
									folderOptions.find(
										(f) => f.value === shownFolder
									)?.label ?? t('organize.noFolder')
								}
								disabled={off}
								onPress={() => setSheet('folder')}
								testID="edit-folder"
							/>
						</View>
						{off && (
							<Text variant="muted" className="text-[13px]">
								{t('organize.offline')}
							</Text>
						)}
					</View>
				)}
				{draft.sections.map((section, si) => (
					<Fragment key={section.id}>
						{!!sectionLabel(section) && (
							<Text
								role="heading"
								variant="muted"
								className="px-1 pt-1 font-sans-semibold text-[13px]"
							>
								{sectionLabel(section)}
							</Text>
						)}
						{section.fields.map((field, fi) => (
							<FieldEditor
								key={field.id}
								field={field}
								label={fieldLabel(field)}
								custom={
									field.label !== null &&
									!fromTemplate(field.id)
								}
								missing={missing.includes(field.id)}
								onChange={(next) =>
									update(
										(d) =>
											void (d.sections[si].fields[fi] =
												next)
									)
								}
								onRemove={() =>
									update((d) => {
										d.sections[si].fields.splice(fi, 1);
									})
								}
								onScan={() => {
									scanFor.current = field.id;
									scanned.wanted = true;
									router.push('/scan');
								}}
							/>
						))}
					</Fragment>
				))}
				<Button
					variant="secondary"
					leadingIcon={Plus}
					onPress={() => setSheet('field')}
					testID="edit-add-field"
				>
					{t('edit.addField')}
				</Button>
				{!isNew && writable && !shared && (
					<Button
						variant="text"
						color="danger"
						leadingIcon={Trash2}
						onPress={() => void trash()}
						testID="edit-trash"
					>
						{t('edit.trash')}
					</Button>
				)}
			</ScrollView>
			<Drawer
				open={sheet === 'type'}
				onOpenChange={(open) => !open && setSheet(null)}
				title={t('edit.type')}
			>
				<ScrollView className="max-h-[480px]">
					{typeGroups(locale, vaultId).map((group) =>
						group.choices.map((c) => (
							<Choice
								key={c.type}
								label={c.name}
								chosen={c.type === draft.type}
								onPress={() =>
									c.type === draft.type
										? setSheet(null)
										: void changeType(c.type)
								}
								testID={`choose-type-${c.type}`}
							/>
						))
					)}
				</ScrollView>
			</Drawer>
			<Drawer
				open={sheet === 'vault'}
				onOpenChange={(open) => !open && setSheet(null)}
				title={t('edit.vault')}
			>
				<View>
					{vaults.map((v) => (
						<Choice
							key={v.id}
							label={v.name}
							chosen={v.id === vaultId}
							onPress={() => {
								setSheet(null);
								if (v.id === vaultId) return;
								setVaultId(v.id);
								// No folder there; back in its own vault it
								// lies where it lay.
								setChosen(
									v.id === entry.vaultId ? undefined : null
								);
							}}
							testID={`choose-vault-${v.name}`}
						/>
					))}
				</View>
			</Drawer>
			<OptionSheet
				open={sheet === 'folder'}
				title={t('organize.folder')}
				options={[
					folderOptions[0],
					{ value: NEW_FOLDER, label: t('organize.folderNew') },
					...folderOptions.slice(1),
				]}
				chosen={shownFolder ?? ''}
				onClose={() => setSheet(null)}
				onChoose={(id) => {
					setSheet(null);
					if (id === NEW_FOLDER)
						setNewFolder({
							mode: 'new',
							area: { kind: 'folder', vaultId },
							id: uuidv7(),
							name: '',
							parentId: shownFolder,
						});
					else setChosen(id || null);
				}}
				testID="choose-folder"
			/>
			<NameSheet
				edit={newFolder}
				onClose={() => setNewFolder(null)}
				onSaved={(made) => setChosen(made.id)}
			/>
			<Drawer
				open={sheet === 'field'}
				onOpenChange={(open) => !open && setSheet(null)}
				title={t('edit.addField')}
			>
				<ScrollView className="max-h-[480px]">
					{FIELD_TYPES.map((type) => (
						<Choice
							key={type}
							label={t(`edit.fieldTypes.${type}`)}
							onPress={() => addField(type)}
							testID={`add-${type}`}
						/>
					))}
				</ScrollView>
			</Drawer>
		</View>
	);
}

/// `item` with field `id` replaced by `change(field)`.
function withField(
	item: ItemJs,
	id: string,
	change: (field: FieldJs) => FieldJs
): ItemJs {
	return {
		...item,
		sections: item.sections.map((s) => ({
			...s,
			fields: s.fields.map((f) => (f.id === id ? change(f) : f)),
		})),
	};
}
