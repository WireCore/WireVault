import { Alert, Button, Text } from '@wirecore/wirelayer-native';
import { targetVault } from '@wirevault/client/model';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { passkeys } from '../../../modules/autofill/passkeys';
import { t } from '../../i18n';
import { applySaved } from '../../lib/autofill';
import { compat } from '../../lib/compat';
import {
	makePasskey,
	passkeysFor,
	saveTargets,
	valueOf,
	withPasskey,
	withoutPasskey,
} from '../../lib/passkeys';
import { useStore, useStoreVersion } from '../../lib/storeBridge';
import { loadVault, selectLists } from '../../lib/vaultData';
import { itemSubtitle } from '../../lib/vaultList';
import { Choice, PasskeySheet } from './Sheet';

const selectReadOnly = (c: typeof compat) => c.readOnly;
const NEW = 'new';

type Props = {
	rpId?: string;
	ids?: string[];
	host?: string;
	origin?: string;
	userId?: string;
	userName?: string;
	userDisplayName?: string;
};

/// Saving a page's new passkey (no mobile board: the extension's X-Passkey
/// as M-Passkey's sheet): "Passkey anlegen", the user and site, "Eintrag"
/// (the site's writable logins, or "Neuer Eintrag" in the default vault)
/// and "Nicht mit WireVault" / "Speichern". The Rust core makes the key; it
/// is saved through the items store (offline queue) before the page gets
/// the answer. A passkey of the call's exclude list: the extension's note,
/// then InvalidStateError.
export function SaveSheet({
	rpId = '',
	ids = [],
	host = '',
	origin = '',
	userId = '',
	userName = '',
	userDisplayName = '',
}: Props) {
	const items = useItemsStore();
	const version = useStoreVersion(items, selectLists);
	const readOnly = useStore(compat, selectReadOnly);
	const [choice, setChoice] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const [exists, setExists] = useState(false);
	useEffect(() => void loadVault(), []);
	// `version` tracks the store.
	const targets = useMemo(
		() => saveTargets(items.items.values(), items, origin, readOnly),
		[version, readOnly]
	);
	const picked = choice ?? targets[0]?.id ?? NEW;
	const vault = targetVault(items.vaults);

	async function save() {
		if (busy || !passkeys) return;
		if (
			ids.length &&
			passkeysFor(items.items.values(), { rpId, ids }).length
		)
			return setExists(true);
		setBusy(true);
		setFailed(false);
		try {
			const made = await makePasskey(rpId);
			const value = valueOf(made, rpId, {
				id: userId,
				name: userName,
				displayName: userDisplayName,
			});
			const entry = items.items.get(picked);
			let id: string;
			if (entry && targets.includes(entry)) {
				id = entry.id;
				await items.save(
					{ ...entry, item: withPasskey(entry.item, value) },
					entry.item
				);
			} else {
				if (!vault) throw new Error('VAULT_NOT_FOUND');
				const draft = await items.create('login', vault);
				id = draft.id;
				const item = withPasskey(
					applySaved(draft.item, {
						title: host,
						url: origin,
						username: userName,
					}),
					value
				);
				await items.save({ ...draft, item }, item);
			}
			if (
				!passkeys.finishCreate(
					made.credentialId,
					made.authenticatorData,
					made.attestationObject,
					made.publicKey
				)
			) {
				// Refused or gone: no passkey the page never got stays behind.
				await undo(id, entry?.id === id, made.credentialId);
				setFailed(true);
			}
		} catch {
			setFailed(true);
		} finally {
			setBusy(false);
		}
	}

	// The new login goes to the trash; an existing one loses the passkey.
	async function undo(id: string, existing: boolean, credentialId: string) {
		const saved = items.items.get(id);
		if (!saved) return;
		await (
			existing
				? items.save(
						{
							...saved,
							item: withoutPasskey(saved.item, credentialId),
						},
						saved.item
					)
				: items.trash(id)
		).catch(() => {});
	}

	if (exists)
		return (
			<PasskeySheet
				title={t('passkey.createTitle')}
				label={t('passkey.createTitle')}
			>
				<Text testID="passkey-exists">{t('passkey.exists')}</Text>
				<Button size="lg" onPress={() => passkeys?.exists()}>
					{t('passkey.ok')}
				</Button>
			</PasskeySheet>
		);

	return (
		<PasskeySheet
			title={t('passkey.createTitle')}
			label={t('passkey.createTitle')}
		>
			<Text variant="muted" className="text-sm leading-[21px]">
				{t('passkey.createText')}
			</Text>
			<Text className="font-sans-semibold text-base">
				{t('passkey.save')}
			</Text>
			<View className="gap-px">
				<Text className="font-sans-semibold text-base">{userName}</Text>
				<Text variant="muted" className="text-[13px]">
					{host}
				</Text>
			</View>
			<Text variant="muted" className="text-[13px]">
				{t('passkey.entry')}
			</Text>
			<ScrollView
				className="max-h-[260px] grow-0 rounded-2xl border border-line bg-card"
				testID="passkey-entries"
			>
				{targets.map((e) => (
					<View key={e.id}>
						<Choice
							entry={e}
							title={e.item.title}
							subtitle={itemSubtitle(e)}
							checked={picked === e.id}
							onPress={() => setChoice(e.id)}
							testID={`passkey-entry-${e.item.title}`}
						/>
						<View className="ml-4 h-px bg-line" />
					</View>
				))}
				<Choice
					entry={null}
					title={t('passkey.newEntry')}
					checked={picked === NEW}
					onPress={() => setChoice(NEW)}
					testID="passkey-entry-new"
				/>
			</ScrollView>
			{failed && (
				<Alert status="danger" variant="simple">
					{t('unlock.error')}
				</Alert>
			)}
			<View className="flex-row gap-2.5">
				<Button
					size="lg"
					variant="secondary"
					className="flex-1"
					onPress={() => passkeys?.cancel()}
					testID="passkey-browser"
				>
					{t('passkey.browser')}
				</Button>
				<Button
					size="lg"
					className="flex-1"
					loading={busy}
					disabled={readOnly || (picked === NEW && !vault)}
					onPress={() => void save()}
					testID="passkey-save"
				>
					{t('passkey.saveButton')}
				</Button>
			</View>
		</PasskeySheet>
	);
}
