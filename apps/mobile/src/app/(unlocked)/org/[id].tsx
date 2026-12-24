import { Button, IconButton, Text } from '@wirecore/wirelayer-native';
import { listMembers, type MemberDto } from '@wirevault/client/lib/orgApi';
import {
	listRequests,
	type RecoveryRequestDto,
} from '@wirevault/client/lib/recoveryApi';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { useLocalSearchParams } from 'expo-router';
import { KeyRound, ScrollText, UserPlus, Users } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CardGroup } from '../../../components/ui/CardGroup';
import { Note } from '../../../components/ui/Note';
import { LinkRow, PersonRow } from '../../../components/ui/Rows';
import { ScreenHeader } from '../../../components/ui/ScreenHeader';
import { t, useLocale, type TextKey } from '../../../i18n';
import { firstName } from '../../../lib/emergency';
import { errorMessage } from '../../../lib/errors';
import { useStore } from '../../../lib/storeBridge';
import { openWebApp } from '../../../lib/webApp';

const selectOrgs = (o: ReturnType<typeof useOrgsStore>) => o.orgs;
const proven = <T,>(action: () => Promise<T>) =>
	useVaultStore().withProof(action);

/// A member is ready once it has its membership key and, as owner or admin,
/// the org key (the web app's member list).
const ready = (m: MemberDto) =>
	!!m.key && (m.role === 'member' || m.orgKeyGranted);

/// M-Organisation: the members with role and whether their keys are set
/// up, open account recoveries (checked in the web app, which compares the
/// fingerprint and needs a fresh sign-in), the teams and the audit log.
/// Inviting, teams, the audit log, policies, service accounts and
/// provisioners are managed in the web app.
export default function OrgScreen() {
	useLocale();
	const { bottom } = useSafeAreaInsets();
	const { id } = useLocalSearchParams<{ id: string }>();
	// Renders again when the orgs load (after unlock, a sync).
	const orgs = useStore(useOrgsStore(), selectOrgs);
	const org = orgs.find((o) => o.id === id);
	const manager = !!org && org.role !== 'member';
	const [members, setMembers] = useState<MemberDto[]>([]);
	const [recoveries, setRecoveries] = useState<RecoveryRequestDto[]>([]);
	const [error, setError] = useState('');

	useEffect(() => {
		let live = true;
		void (async () => {
			try {
				const [m, r] = await Promise.all([
					proven(() => listMembers(id)),
					manager && org?.orgKey?.grant
						? proven(() => listRequests(id))
						: [],
				]);
				if (!live) return;
				setMembers(m.filter((x) => !x.service));
				setRecoveries(r);
			} catch (e) {
				if (live) setError(errorMessage(e));
			}
		})();
		return () => {
			live = false;
		};
	}, [id, manager, org?.orgKey?.grant]);

	if (!org) return null;
	const web = () => openWebApp(`/orgs/${org.id}`);

	return (
		<View className="flex-1 bg-bg">
			<ScreenHeader
				title={org.name}
				action={
					manager && (
						<IconButton
							icon={UserPlus}
							label={t('org.invite')}
							variant="text"
							size="lg"
							onPress={web}
							testID="org-invite"
						/>
					)
				}
			/>
			<ScrollView
				contentContainerClassName="gap-4 px-4 pt-2"
				contentContainerStyle={{ paddingBottom: bottom + 34 }}
			>
				{!!error && (
					<Text className="text-danger" testID="org-error">
						{error}
					</Text>
				)}
				{recoveries.map((r) => (
					<Note
						key={r.id}
						icon={KeyRound}
						tone="info"
						title={t('org.recovery', {
							name: firstName(r.name || r.email),
						})}
						text={t('org.recoveryText', {
							name: firstName(r.name || r.email),
						})}
						action={
							<Button variant="soft" onPress={web}>
								{t('org.check')}
							</Button>
						}
						testID={`org-recovery-${r.id}`}
					/>
				))}
				<CardGroup title={t('org.members')} testID="org-members">
					{members.map((m) => (
						<PersonRow
							key={m.memberId}
							name={m.name || m.email}
							title={m.name || m.email}
							subtitle={t(`org.roles.${m.role}` as TextKey)}
							badge={
								ready(m)
									? {
											text: t('org.ready'),
											variant: 'success',
										}
									: {
											text: t('org.waiting'),
											variant: 'warn',
										}
							}
							testID={`org-member-${m.email}`}
						/>
					))}
				</CardGroup>
				<CardGroup>
					<LinkRow
						icon={Users}
						label={t('org.teams')}
						value={String(org.teams.length)}
						onPress={web}
						testID="org-teams"
					/>
					{manager && (
						<LinkRow
							icon={ScrollText}
							label={t('org.audit')}
							onPress={web}
							testID="org-audit"
						/>
					)}
				</CardGroup>
				<Text variant="muted" className="px-1 text-[13px] leading-5">
					{t('org.webApp')}
				</Text>
			</ScrollView>
		</View>
	);
}
