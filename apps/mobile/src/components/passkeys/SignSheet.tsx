import { Alert, Button, Text } from '@wirecore/wirelayer-native';
import { useItemsStore } from '@wirevault/client/stores/items';
import { Fingerprint } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { passkeys } from '../../../modules/autofill/passkeys';
import { t, useLocale } from '../../i18n';
import { urlsOf } from '../../lib/autofill';
import { markUsed } from '../../lib/copy';
import { formatDay } from '../../lib/itemView';
import { passkeysFor, signPasskey, type Passkey } from '../../lib/passkeys';
import { useStore, useStoreVersion } from '../../lib/storeBridge';
import { loadVault, selectLists, vaultData } from '../../lib/vaultData';
import { useColor } from '../ui/useColor';
import { Choice, PasskeySheet } from './Sheet';

const selectState = (v: typeof vaultData) => v.state;

type Props = {
	rpId?: string;
	ids?: string[];
	credentialId?: string | null;
	package?: string;
	clientDataHash?: string;
	/// The vault was unlocked in this sheet: that was the confirmation.
	unlockedHere: boolean;
};

/// M-Passkey: "Als {user} anmelden?" with the passkey the user chose in the
/// system's list, confirmed with the fingerprint (if the phone has one and
/// the vault was not just unlocked here; otherwise the tap confirms).
/// "Anderen Passkey verwenden" lists the call's other passkeys. The Rust
/// core signs; the activity checks the answer against the call.
export function SignSheet({
	rpId = '',
	ids = [],
	credentialId,
	package: app,
	clientDataHash = '',
	unlockedHere,
}: Props) {
	const locale = useLocale();
	const items = useItemsStore();
	const version = useStoreVersion(items, selectLists);
	const muted = useColor('text-muted');
	const [choosing, setChoosing] = useState(false);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	useEffect(() => void loadVault(), []);
	// `version` tracks the store.
	const found = useMemo(
		() => passkeysFor(items.items.values(), { rpId, ids, package: app }),
		[version]
	);
	const chosen = found.find((p) => p.value.credentialId === credentialId);
	const shown = choosing || !chosen ? found : [chosen];
	const finger = !unlockedHere && !!passkeys?.canConfirm();

	// Gone meanwhile (deleted, trashed): nothing to sign with.
	const loaded = useStore(vaultData, selectState) === 'done';
	useEffect(() => {
		if (loaded && !found.length) passkeys?.cancel();
	}, [loaded, found.length]);

	async function use(passkey: Passkey) {
		if (busy || !passkeys) return;
		setBusy(true);
		setFailed(false);
		try {
			if (
				finger &&
				!(await passkeys.confirm(t('passkey.finger'), t('edit.cancel')))
			)
				return;
			const signed = await signPasskey(passkey.value, clientDataHash);
			const urls = urlsOf(passkey.entry.item);
			const done = passkeys.finishGet(
				passkey.value.credentialId,
				passkey.value.userHandle,
				signed.authenticatorData,
				signed.signature,
				urls.map((u) => u.value),
				urls.map((u) => u.match ?? null)
			);
			if (done) markUsed(passkey.entry);
			else setFailed(true);
		} catch {
			setFailed(true);
		} finally {
			setBusy(false);
		}
	}

	// The board: the fingerprint prompt comes with the sheet.
	const asked = useRef(false);
	useEffect(() => {
		if (!chosen || !finger || asked.current) return;
		asked.current = true;
		void use(chosen);
	}, [chosen]);

	if (!found.length) return null;
	const title =
		chosen && !choosing
			? t('passkey.signInAs', { user: chosen.value.userName })
			: t('passkey.dialog');
	return (
		<PasskeySheet title={title} label={t('passkey.dialog')}>
			<ScrollView
				className="max-h-[320px] grow-0 rounded-2xl border border-line bg-card"
				testID="passkey-list"
			>
				{shown.map((p, i) => (
					<View key={p.value.credentialId}>
						{i > 0 && <View className="ml-4 h-px bg-line" />}
						<Choice
							entry={p.entry}
							title={p.entry.item.title}
							subtitle={t('passkey.from', {
								user: p.value.userName,
								date: formatDay(p.value.createdAt, locale),
							})}
							checked={!choosing && p === chosen}
							onPress={() => void use(p)}
							testID={`passkey-${p.entry.item.title}`}
						/>
					</View>
				))}
			</ScrollView>
			{finger && (
				<View className="items-center gap-2.5 py-2">
					<View className="h-[72px] w-[72px] items-center justify-center rounded-full border border-line-2">
						<Fingerprint size={36} color={muted} />
					</View>
					<Text variant="muted" className="text-sm leading-[21px]">
						{t('passkey.finger')}
					</Text>
				</View>
			)}
			{failed && (
				<Alert status="danger" variant="simple">
					{t('unlock.error')}
				</Alert>
			)}
			{!choosing && found.length > 1 && (
				<Button
					size="lg"
					variant="text"
					onPress={() => setChoosing(true)}
					testID="passkey-other"
				>
					{t('passkey.other')}
				</Button>
			)}
		</PasskeySheet>
	);
}
