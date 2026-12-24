import {
	Avatar,
	Button,
	IconButton,
	Text,
	confirm,
} from '@wirecore/wirelayer-native';
import type { OwnedContactDto } from '@wirevault/client/lib/emergencyApi';
import { useEmergencyStore } from '@wirevault/client/stores/emergency';
import { useFocusEffect } from 'expo-router';
import { UserPlus } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CardGroup } from '../../components/ui/CardGroup';
import { PersonRow } from '../../components/ui/Rows';
import { ScreenHeader } from '../../components/ui/ScreenHeader';
import { t, useLocale, type TextKey } from '../../i18n';
import {
	accessLine,
	askingContacts,
	contactName,
	daysUntil,
	firstName,
	stateVariant,
} from '../../lib/emergency';
import { errorMessage } from '../../lib/errors';
import { formatDay } from '../../lib/itemView';
import { useStoreVersion } from '../../lib/storeBridge';
import { openWebApp } from '../../lib/webApp';

type Emergency = ReturnType<typeof useEmergencyStore>;
const selectLists = (e: Emergency) => [e.contacts, e.trusted, e.needsConfirm];

/// M-Notfall: a trusted person's request with "Ablehnen" and "Freigeben"
/// (asked first, as on the web), the own trusted people and those who named
/// the user, each with kind, wait and state. Opening the page sends the
/// keys that are due (the client's `refresh`, as the web page). Naming a
/// person, confirming a fingerprint, accepting, asking for access, reading
/// granted vaults and the takeover (a mobile session is never fresh enough
/// for it, A-RA) happen in the web app.
export default function EmergencyScreen() {
	const locale = useLocale();
	const { bottom } = useSafeAreaInsets();
	const store = useEmergencyStore();
	useStoreVersion(store, selectLists);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState('');

	useFocusEffect(
		useCallback(() => {
			setError('');
			void store
				.refresh()
				.catch((e: unknown) => setError(errorMessage(e)));
		}, [store])
	);

	async function step(id: string, action: () => Promise<unknown>) {
		setBusy(id);
		setError('');
		try {
			await action();
		} catch (e) {
			setError(errorMessage(e));
		} finally {
			setBusy(null);
		}
	}

	async function approve(c: OwnedContactDto) {
		const name = contactName(c);
		const yes = await confirm({
			title: t('emergency.approveTitle'),
			description: [
				t('emergency.approveBody', { name }),
				...(c.kind === 'takeover'
					? [t('emergency.approveTakeover', { name })]
					: []),
			].join(' '),
			confirmLabel: t('emergency.approve'),
			cancelLabel: t('emergency.cancel'),
			status: c.kind === 'takeover' ? 'danger' : undefined,
		});
		if (yes) await step(c.id, () => store.approve(c.id));
	}

	const now = Date.now();
	const stateBadge = (c: OwnedContactDto) =>
		store.needsConfirm.has(c.id)
			? { text: t('emergency.states.confirm'), variant: 'warn' as const }
			: {
					text: t(`emergency.states.${c.state}` as TextKey),
					variant: stateVariant(c.state),
				};

	return (
		<View className="flex-1 bg-bg">
			<ScreenHeader
				title={t('emergency.title')}
				action={
					<IconButton
						icon={UserPlus}
						label={t('emergency.invite')}
						variant="text"
						size="lg"
						onPress={() => openWebApp('/emergency')}
						testID="emergency-invite"
					/>
				}
			/>
			<ScrollView
				contentContainerClassName="gap-4 px-4 pt-2"
				contentContainerStyle={{ paddingBottom: bottom + 20 }}
			>
				{!!error && (
					<Text className="text-danger" testID="emergency-error">
						{error}
					</Text>
				)}
				{askingContacts(store.contacts).map((c) => {
					const name = firstName(contactName(c));
					const days = daysUntil(c.waitEndsAt!, now);
					const takeover = c.kind === 'takeover';
					return (
						<View
							key={c.id}
							className="gap-3.5 rounded-2xl border border-line-2 p-4"
							testID={`emergency-ask-${c.id}`}
						>
							<View className="flex-row items-center gap-3">
								<Avatar name={contactName(c)} size="lg" />
								<View className="flex-1 gap-px">
									<Text className="font-sans-semibold text-base">
										{t('emergency.asks', { name })}
									</Text>
									<Text
										variant="muted"
										className="text-[13px]"
									>
										{t('emergency.freeOn', {
											date: formatDay(
												c.waitEndsAt!,
												locale
											),
										})}
									</Text>
								</View>
							</View>
							<Text className="text-[15px] leading-[22px]">
								{days === 1
									? t(
											takeover
												? 'emergency.asksTakeoverOne'
												: 'emergency.asksViewOne',
											{ name }
										)
									: t(
											takeover
												? 'emergency.asksTakeover'
												: 'emergency.asksView',
											{ name, count: String(days) }
										)}
							</Text>
							<View className="flex-row gap-2.5">
								<Button
									size="lg"
									color="danger"
									className="flex-1"
									disabled={!!busy}
									loading={busy === c.id}
									onPress={() =>
										void step(c.id, () =>
											store.reject(c.id)
										)
									}
									testID="emergency-reject"
								>
									{t('emergency.reject')}
								</Button>
								<Button
									size="lg"
									variant="outline"
									className="flex-1"
									disabled={!!busy}
									onPress={() => void approve(c)}
									testID="emergency-approve"
								>
									{t('emergency.approve')}
								</Button>
							</View>
						</View>
					);
				})}
				{store.contacts.length ? (
					<CardGroup title={t('emergency.own')}>
						{store.contacts.map((c) => (
							<PersonRow
								key={c.id}
								name={contactName(c)}
								title={contactName(c)}
								subtitle={accessLine(c.kind, c.waitDays)}
								badge={stateBadge(c)}
								onPress={() => openWebApp('/emergency')}
								testID={`emergency-own-${c.id}`}
							/>
						))}
					</CardGroup>
				) : (
					<View className="gap-2">
						<Text
							role="heading"
							variant="muted"
							className="px-1 font-sans-semibold text-[13px]"
						>
							{t('emergency.own')}
						</Text>
						<Text variant="muted" className="px-1">
							{t('emergency.noContacts')}
						</Text>
					</View>
				)}
				{store.trusted.length ? (
					<CardGroup title={t('emergency.trusted')}>
						{store.trusted.map((c) => (
							<PersonRow
								key={c.id}
								name={c.owner.name || c.owner.email}
								title={c.owner.name || c.owner.email}
								subtitle={accessLine(c.kind, c.waitDays)}
								onPress={() =>
									openWebApp(
										c.state === 'granted' &&
											c.kind === 'view'
											? `/emergency/${c.id}`
											: '/emergency'
									)
								}
								testID={`emergency-trusted-${c.id}`}
							/>
						))}
					</CardGroup>
				) : (
					<View className="gap-2">
						<Text
							role="heading"
							variant="muted"
							className="px-1 font-sans-semibold text-[13px]"
						>
							{t('emergency.trusted')}
						</Text>
						<Text variant="muted" className="px-1">
							{t('emergency.noTrusted')}
						</Text>
					</View>
				)}
			</ScrollView>
		</View>
	);
}
