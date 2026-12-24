import {
	Alert,
	Button,
	Drawer,
	IconButton,
	Switch,
	Text,
} from '@wirecore/wirelayer-native';
import type { PendingEntry } from '@wirevault/client/lib/pendingQueue';
import { router } from 'expo-router';
import {
	ArrowLeft,
	CloudOff,
	ExternalLink,
	Languages,
	SunMoon,
	TextCursorInput,
} from 'lucide-react-native';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { autofill } from '../../../modules/autofill';
import { PendingSheet } from '../../components/PendingSheet';
import { useAutofillOn } from '../../components/autofill/useAutofillOn';
import { Choice } from '../../components/edit/FieldEditor';
import { CardGroup } from '../../components/ui/CardGroup';
import { LinkRow } from '../../components/ui/Rows';
import { t, useLocale, type TextKey } from '../../i18n';
import {
	biometric,
	disableBiometric,
	enableBiometric,
} from '../../lib/biometric';
import { pendingQueue } from '../../lib/client';
import { disconnect } from '../../lib/connection';
import { lockOnLeave, lockVault, setLockOnLeave } from '../../lib/locking';
import { offline } from '../../lib/offline';
import {
	APPEARANCES,
	LANGUAGES,
	appearance,
	language,
	setAppearanceChoice,
	setLanguageChoice,
} from '../../lib/preferences';
import { useStore } from '../../lib/storeBridge';
import { openWebApp } from '../../lib/webApp';

const selectAvailable = (b: typeof biometric) => b.available;
const selectEnabled = (b: typeof biometric) => b.enabled;
const selectSynced = (o: typeof offline) => o.syncedAt;

/// M-Einstellungen and the disconnect (M-Trennen). Clearing the clipboard
/// and hiding the content in the app overview are always on (the app's
/// rules), so their switches only show it. "Automatisch ausfüllen" (Android)
/// shows whether WireVault is the system's autofill service and leads to
/// M-Autofill-an.
export default function Settings() {
	const locale = useLocale();
	const { top, bottom } = useSafeAreaInsets();
	const available = useStore(biometric, selectAvailable);
	const enabled = useStore(biometric, selectEnabled);
	const [leave, setLeave] = useState(lockOnLeave);
	const [waiting, setWaiting] = useState<PendingEntry[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const syncedAt = useStore(offline, selectSynced);
	const [sheet, setSheet] = useState<'appearance' | 'language' | null>(null);
	const [look, setLook] = useState(appearance);
	const [lang, setLang] = useState(language);
	const autofillOn = useAutofillOn();

	async function toggleBiometric(on: boolean) {
		setFailed(false);
		try {
			if (on) await enableBiometric(t('settings.biometric'));
			else await disableBiometric();
		} catch (error) {
			// A closed prompt says nothing.
			if (!/cancel/i.test((error as Error).message)) setFailed(true);
		}
	}

	async function leaveAccount() {
		setBusy(true);
		// Disconnected first: the app goes to connecting, not to unlocking.
		// The keys go even if the disconnect fails.
		try {
			await disconnect();
		} finally {
			await lockVault().catch(() => {});
		}
	}

	// With changes still waiting for the server it asks first (M-Trennen).
	async function askDisconnect() {
		const entries = (await pendingQueue().getValue()) ?? [];
		if (entries.length) setWaiting(entries);
		else await leaveAccount();
	}

	return (
		<View className="flex-1 bg-bg">
			<View
				className="flex-row items-center gap-1 pb-1 pl-1 pr-2"
				style={{ paddingTop: top + 6 }}
			>
				<IconButton
					icon={ArrowLeft}
					label={t('settings.back')}
					variant="text"
					size="lg"
					onPress={() => router.back()}
				/>
				<Text
					role="heading"
					className="flex-1 font-sans-semibold text-[17px] tracking-[-0.26px]"
				>
					{t('settings.title')}
				</Text>
			</View>
			<ScrollView
				contentContainerClassName="gap-4 px-4 pt-2"
				contentContainerStyle={{ paddingBottom: bottom + 34 }}
			>
				<View className="gap-2">
					<Text
						role="heading"
						variant="muted"
						className="px-1 font-sans-semibold text-[13px]"
					>
						{t('settings.security')}
					</Text>
					<View className="overflow-hidden rounded-2xl border border-line bg-card">
						{available && (
							<Row
								label={t('settings.biometric')}
								text={t('settings.biometricText')}
								checked={enabled}
								onChange={(on) => void toggleBiometric(on)}
								testID="setting-biometric"
							/>
						)}
						{available && <View className="ml-4 h-px bg-line" />}
						<Row
							label={t('settings.lockOnLeave')}
							text={t('settings.lockOnLeaveText')}
							checked={leave}
							onChange={(on) => {
								setLockOnLeave(on);
								setLeave(on);
							}}
							testID="setting-lock-on-leave"
						/>
						<View className="ml-4 h-px bg-line" />
						<Row
							label={t('settings.clipboard')}
							text={t('settings.clipboardText')}
							checked
							disabled
							testID="setting-clipboard"
						/>
						<View className="ml-4 h-px bg-line" />
						<Row
							label={t('settings.overview')}
							checked
							disabled
							testID="setting-overview"
						/>
					</View>
					{failed && (
						<Alert status="danger" variant="simple">
							{t('settings.biometricFailed')}
						</Alert>
					)}
				</View>
				<CardGroup title={t('settings.device')}>
					{autofill && (
						<LinkRow
							icon={TextCursorInput}
							label={t('autofill.row')}
							value={t(
								autofillOn ? 'autofill.on' : 'autofill.off'
							)}
							onPress={() => router.push('/autofill')}
							testID="setting-autofill"
						/>
					)}
					<LinkRow
						icon={CloudOff}
						label={t('settings.offline')}
						value={
							syncedAt
								? t('settings.offlineAt', {
										time: new Date(
											syncedAt
										).toLocaleTimeString(locale, {
											hour: '2-digit',
											minute: '2-digit',
										}),
									})
								: t('settings.offlineNone')
						}
						onPress={() => router.navigate('/vault')}
						testID="setting-offline"
					/>
				</CardGroup>
				<CardGroup title={t('settings.account')}>
					<LinkRow
						icon={ExternalLink}
						label={t('settings.webApp')}
						onPress={() => openWebApp('/settings')}
						testID="setting-web-app"
					/>
					<LinkRow
						icon={SunMoon}
						label={t('settings.appearance')}
						value={t(`settings.appearances.${look}` as TextKey)}
						onPress={() => setSheet('appearance')}
						testID="setting-appearance"
					/>
					<LinkRow
						icon={Languages}
						label={t('settings.language')}
						value={t(`settings.languages.${lang}` as TextKey)}
						onPress={() => setSheet('language')}
						testID="setting-language"
					/>
				</CardGroup>
				<Button
					size="lg"
					block
					variant="soft"
					color="danger"
					loading={busy}
					onPress={() => void askDisconnect()}
					testID="disconnect"
				>
					{t('settings.disconnect')}
				</Button>
			</ScrollView>
			<PendingSheet
				entries={waiting}
				busy={busy}
				onStay={() => setWaiting(null)}
				onDiscard={() => void leaveAccount()}
			/>
			<Drawer
				open={!!sheet}
				onOpenChange={(open) => !open && setSheet(null)}
				title={
					sheet === 'language'
						? t('settings.language')
						: t('settings.appearance')
				}
			>
				<View>
					{sheet === 'appearance' &&
						APPEARANCES.map((a) => (
							<Choice
								key={a}
								label={t(
									`settings.appearances.${a}` as TextKey
								)}
								chosen={a === look}
								onPress={() => {
									setAppearanceChoice(a);
									setLook(a);
									setSheet(null);
								}}
								testID={`appearance-${a}`}
							/>
						))}
					{sheet === 'language' &&
						LANGUAGES.map((l) => (
							<Choice
								key={l}
								label={t(`settings.languages.${l}` as TextKey)}
								chosen={l === lang}
								onPress={() => {
									setLanguageChoice(l);
									setLang(l);
									setSheet(null);
								}}
								testID={`language-${l}`}
							/>
						))}
				</View>
			</Drawer>
		</View>
	);
}

function Row({
	label,
	text,
	checked,
	onChange,
	disabled,
	testID,
}: {
	label: string;
	text?: string;
	checked: boolean;
	onChange?: (on: boolean) => void;
	disabled?: boolean;
	testID: string;
}) {
	return (
		<View className="px-4 py-3">
			<Switch
				checked={checked}
				onCheckedChange={onChange}
				description={text}
				disabled={disabled}
				testID={testID}
			>
				{label}
			</Switch>
		</View>
	);
}
