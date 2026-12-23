import {
	Avatar,
	Button,
	Drawer,
	IconButton,
	Switch,
	Text,
} from '@wirecore/wirelayer-native';
import type { PendingEntry } from '@wirevault/client/lib/pendingQueue';
import { useItemsStore } from '@wirevault/client/stores/items';
import { router } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t, useLocale, type Locale } from '../../i18n';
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

// When a waiting change was made: its id is a UUIDv7, whose first 48 bits
// are the milliseconds.
const madeAt = (entry: PendingEntry, locale: Locale) =>
	new Date(
		parseInt(entry.id.replace(/-/g, '').slice(0, 12), 16)
	).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

/// The security part of M-Einstellungen and the disconnect (M-Trennen);
/// the rest of the board comes with the other settings.
export default function Settings() {
	const locale = useLocale();
	const { top, bottom } = useSafeAreaInsets();
	const available = useStore(biometric, selectAvailable);
	const enabled = useStore(biometric, selectEnabled);
	const [leave, setLeave] = useState(lockOnLeave);
	const [waiting, setWaiting] = useState<PendingEntry[] | null>(null);
	const [busy, setBusy] = useState(false);

	function toggleBiometric(on: boolean) {
		void (
			on ? enableBiometric(t('settings.biometric')) : disableBiometric()
		).catch(() => {});
	}

	async function leaveAccount() {
		setBusy(true);
		// Disconnected first: the app goes to connecting, not to unlocking.
		await disconnect();
		await lockVault().catch(() => {});
	}

	// With changes still waiting for the server it asks first (M-Trennen).
	async function askDisconnect() {
		const entries = (await pendingQueue().getValue()) ?? [];
		if (entries.length) setWaiting(entries);
		else await leaveAccount();
	}

	const titleOf = (id: string) =>
		useItemsStore().items.get(id)?.item.title || t('disconnect.untitled');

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
								onChange={toggleBiometric}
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
			<Drawer
				open={!!waiting}
				onOpenChange={(open) => !open && setWaiting(null)}
				title={t('disconnect.label')}
				closable={false}
			>
				{waiting && (
					<View className="gap-4">
						<Text
							role="heading"
							className="font-sans-bold text-xl leading-[25px] tracking-[-0.6px]"
						>
							{waiting.length === 1
								? t('disconnect.titleOne')
								: t('disconnect.title', {
										count: String(waiting.length),
									})}
						</Text>
						<Text
							variant="muted"
							className="text-[15px] leading-[22px]"
						>
							{t('disconnect.text')}
						</Text>
						<View>
							{waiting.map((entry, i) => (
								<View
									key={entry.id}
									className={`flex-row items-center gap-3 py-[11px] ${i < waiting.length - 1 ? 'border-b border-line' : ''}`}
								>
									<Avatar
										name={titleOf(entry.itemId)}
										shape="square"
									/>
									<View className="flex-1 gap-px">
										<Text className="font-sans-semibold text-sm">
											{titleOf(entry.itemId)}
										</Text>
										<Text
											variant="muted"
											className="text-[13px] leading-[19px]"
										>
											{t(
												entry.kind === 'create'
													? 'disconnect.created'
													: 'disconnect.changed',
												{ time: madeAt(entry, locale) }
											)}
										</Text>
									</View>
								</View>
							))}
						</View>
						<Button
							size="lg"
							block
							onPress={() => setWaiting(null)}
							testID="disconnect-stay"
						>
							{t('disconnect.stay')}
						</Button>
						<Button
							size="lg"
							block
							variant="soft"
							color="danger"
							loading={busy}
							onPress={() => void leaveAccount()}
							testID="disconnect-discard"
						>
							{t('disconnect.discard')}
						</Button>
					</View>
				)}
			</Drawer>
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
