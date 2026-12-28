import { Avatar, Button, Text } from '@wirecore/wirelayer-native';
import { useEmergencyStore } from '@wirevault/client/stores/emergency';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSendsStore } from '@wirevault/client/stores/sends';
import { useSessionStore } from '@wirevault/client/stores/session';
import { router, useFocusEffect } from 'expo-router';
import {
	Building2,
	ChevronRight,
	LifeBuoy,
	Lock,
	Send,
	Settings,
	TextCursorInput,
	Trash2,
} from 'lucide-react-native';
import { useCallback } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { autofill } from '../../../../modules/autofill';
import { CardGroup } from '../../../components/ui/CardGroup';
import { LinkRow } from '../../../components/ui/Rows';
import { TabHeader } from '../../../components/ui/TabHeader';
import { useColor } from '../../../components/ui/useColor';
import { t, useLocale } from '../../../i18n';
import { connection } from '../../../lib/connection';
import { askingContacts } from '../../../lib/emergency';
import { lockVault } from '../../../lib/locking';
import { waitingSubmissions } from '../../../lib/sends';
import { useStore } from '../../../lib/storeBridge';

type Sends = ReturnType<typeof useSendsStore>;
type Emergency = ReturnType<typeof useEmergencyStore>;
const selectWaiting = (s: Sends) => waitingSubmissions(s.requests);
const selectAsking = (e: Emergency) => askingContacts(e.contacts).length;
const selectOrgs = (o: ReturnType<typeof useOrgsStore>) => o.orgs;
const selectName = (c: typeof connection) => c.name || c.email || '';
const selectImage = (s: ReturnType<typeof useSessionStore>) => s.user?.image;
const selectServer = (c: typeof connection) => c.server ?? '';

/// M-Mehr: the account, Send and requests, each organisation, emergency
/// access, the trash, the settings, "Automatisch ausfüllen" (Android, to
/// M-Autofill-an) and "Jetzt sperren". The badges count
/// waiting submissions and emergency requests; they load whenever the tab
/// shows (offline they stay as they were).
export default function More() {
	useLocale();
	const { bottom } = useSafeAreaInsets();
	const sends = useSendsStore();
	const emergency = useEmergencyStore();
	const waiting = useStore(sends, selectWaiting);
	const asking = useStore(emergency, selectAsking);
	const orgs = useStore(useOrgsStore(), selectOrgs);
	const name = useStore(connection, selectName);
	const image = useStore(useSessionStore(), selectImage);
	const server = useStore(connection, selectServer);
	const muted = useColor('text-muted');

	useFocusEffect(
		useCallback(() => {
			void sends.load().catch(() => {});
			void emergency.load().catch(() => {});
		}, [sends, emergency])
	);

	return (
		<View className="flex-1 bg-bg">
			<TabHeader title={t('nav.more')} />
			<ScrollView
				contentContainerClassName="gap-4 px-4 pt-2"
				contentContainerStyle={{ paddingBottom: bottom + 20 }}
			>
				<Pressable
					role="link"
					onPress={() => router.push('/settings')}
					testID="more-account"
					className="min-h-[62px] flex-row items-center gap-3 rounded-2xl border border-line bg-card px-3.5 py-[9px]"
				>
					<Avatar name={name} src={image ?? undefined} size="lg" />
					<View className="flex-1 gap-px">
						<Text
							numberOfLines={1}
							className="font-sans-semibold text-base"
						>
							{name}
						</Text>
						<Text
							variant="muted"
							numberOfLines={1}
							className="text-[13px]"
						>
							{server.replace(/^https?:\/\//, '')}
						</Text>
					</View>
					<ChevronRight size={18} color={muted} />
				</Pressable>
				<CardGroup>
					<LinkRow
						icon={Send}
						label={t('more.sends')}
						badge={
							waiting
								? {
										text: t('more.sendsNew', {
											count: String(waiting),
										}),
										variant: 'info',
									}
								: undefined
						}
						onPress={() => router.push('/sends')}
						testID="more-sends"
					/>
					{orgs.map((org) => (
						<LinkRow
							key={org.id}
							icon={Building2}
							label={org.name}
							onPress={() => router.push(`/org/${org.id}`)}
							testID={`more-org-${org.name}`}
						/>
					))}
					<LinkRow
						icon={LifeBuoy}
						label={t('more.emergency')}
						badge={
							asking
								? {
										text:
											asking === 1
												? t('more.emergencyAsk')
												: t('more.emergencyAsks', {
														count: String(asking),
													}),
										variant: 'warn',
									}
								: undefined
						}
						onPress={() => router.push('/emergency')}
						testID="more-emergency"
					/>
					<LinkRow
						icon={Trash2}
						label={t('trash.title')}
						onPress={() => router.push('/trash')}
						testID="more-trash"
					/>
				</CardGroup>
				<CardGroup>
					<LinkRow
						icon={Settings}
						label={t('more.settings')}
						onPress={() => router.push('/settings')}
						testID="more-settings"
					/>
					{autofill && (
						<LinkRow
							icon={TextCursorInput}
							label={t('autofill.row')}
							onPress={() => router.push('/autofill')}
							testID="more-autofill"
						/>
					)}
				</CardGroup>
				<Button
					size="lg"
					block
					variant="outline"
					leadingIcon={Lock}
					onPress={() => void lockVault().catch(() => {})}
					testID="lock-now"
				>
					{t('more.lock')}
				</Button>
			</ScrollView>
		</View>
	);
}
