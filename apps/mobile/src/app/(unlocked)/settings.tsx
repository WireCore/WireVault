import {
	Alert,
	Button,
	IconButton,
	Switch,
	Text,
} from '@wirecore/wirelayer-native';
import type { PendingEntry } from '@wirevault/client/lib/pendingQueue';
import { router } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PendingSheet } from '../../components/PendingSheet';
import { t, useLocale } from '../../i18n';
import {
	biometric,
	disableBiometric,
	enableBiometric,
} from '../../lib/biometric';
import { pendingQueue } from '../../lib/client';
import { disconnect } from '../../lib/connection';
import { lockOnLeave, lockVault, setLockOnLeave } from '../../lib/locking';
import { useStore } from '../../lib/storeBridge';

const selectAvailable = (b: typeof biometric) => b.available;
const selectEnabled = (b: typeof biometric) => b.enabled;

/// The security part of M-Einstellungen and the disconnect (M-Trennen);
/// the rest of the board comes with the other settings.
export default function Settings() {
	useLocale();
	const { top, bottom } = useSafeAreaInsets();
	const available = useStore(biometric, selectAvailable);
	const enabled = useStore(biometric, selectEnabled);
	const [leave, setLeave] = useState(lockOnLeave);
	const [waiting, setWaiting] = useState<PendingEntry[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);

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
					</View>
					{failed && (
						<Alert status="danger" variant="simple">
							{t('settings.biometricFailed')}
						</Alert>
					)}
				</View>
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
		</View>
	);
}

function Row({
	label,
	text,
	checked,
	onChange,
	testID,
}: {
	label: string;
	text: string;
	checked: boolean;
	onChange: (on: boolean) => void;
	testID: string;
}) {
	return (
		<View className="px-4 py-3">
			<Switch
				checked={checked}
				onCheckedChange={onChange}
				description={text}
				testID={testID}
			>
				{label}
			</Switch>
		</View>
	);
}
