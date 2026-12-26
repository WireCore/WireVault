import { Button, Drawer, Text, confirm } from '@wirecore/wirelayer-native';
import { listMembers, type MemberDto } from '@wirevault/client/lib/orgApi';
import {
	grantKey,
	shareCandidates,
	type Candidate,
} from '@wirevault/client/lib/shareRules';
import { listTeamMembers } from '@wirevault/client/lib/teamApi';
import {
	listItemGrants,
	people as listPeople,
	updateItemGrant,
	type ItemGrantDto,
	type PersonDto,
} from '@wirevault/client/lib/vaultApi';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useTeamsStore } from '@wirevault/client/stores/teams';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { router, useLocalSearchParams } from 'expo-router';
import { Search, Send, Users } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Choice } from '../../../components/edit/FieldEditor';
import { CardGroup } from '../../../components/ui/CardGroup';
import { Fingerprint } from '../../../components/ui/Fingerprint';
import { LinkRow, PersonRow } from '../../../components/ui/Rows';
import { ScreenHeader } from '../../../components/ui/ScreenHeader';
import { useColor } from '../../../components/ui/useColor';
import { t, useLocale } from '../../../i18n';
import { errorMessage } from '../../../lib/errors';
import { formatDay } from '../../../lib/itemView';
import { useStoreVersion } from '../../../lib/storeBridge';
import { matching } from '../../../lib/sharing';

type Role = 'read' | 'write';
const proven = <T,>(action: () => Promise<T>) =>
	useVaultStore().withProof(action);
const roleText = (role: Role) =>
	t(role === 'read' ? 'share.read' : 'share.write');

/// M-Eintrag-teilen: who has the item ("Geteilt mit", each with the access
/// to change or take back), "Person oder Team" to find someone of the
/// item's org (a private item: of the own orgs), whose key fingerprint is
/// shown in full before the item key is wrapped to it (the client's
/// `shareItem`), and "An jemanden ohne Konto schicken" (M-Send). Only for
/// who manages the vault; the server checks it again.
export default function ShareItem() {
	const locale = useLocale();
	const { bottom } = useSafeAreaInsets();
	const { id } = useLocalSearchParams<{ id: string }>();
	const items = useItemsStore();
	const entry = items.items.get(id);
	const orgId = items.vaults.find((v) => v.id === entry?.vaultId)?.orgId;
	// The org's teams as the teams store has them; renders again when they load.
	const teamsStore = useTeamsStore();
	const selectTeams = useCallback(
		(s: typeof teamsStore) => (orgId ? s.teams(orgId) : []),
		[orgId]
	);
	const teamsVersion = useStoreVersion(teamsStore, selectTeams);
	const teams = useMemo(
		() => selectTeams(teamsStore),
		// `teamsVersion` tracks the store.
		[selectTeams, teamsStore, teamsVersion]
	);
	const [grants, setGrants] = useState<ItemGrantDto[]>([]);
	const [members, setMembers] = useState<MemberDto[]>([]);
	const [people, setPeople] = useState<PersonDto[]>([]);
	const [teamSizes, setTeamSizes] = useState(new Map<string, number>());
	const [query, setQuery] = useState('');
	const [picked, setPicked] = useState<Candidate | null>(null);
	const [role, setRole] = useState<Role>('read');
	const [open, setOpen] = useState<ItemGrantDto | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const muted = useColor('text-muted');

	// Runs a change and reads the lists again, also after a failure: the
	// grant routes answer without a list (as the web app's dialog).
	const run = useCallback(
		async (action: () => Promise<unknown>) => {
			setBusy(true);
			setError('');
			try {
				await action();
			} catch (e) {
				setError(errorMessage(e));
			}
			try {
				const [g, m, p] = await Promise.all([
					proven(() => listItemGrants(id)),
					orgId ? proven(() => listMembers(orgId)) : [],
					orgId ? [] : proven(() => listPeople()),
				]);
				const sizes = new Map<string, number>();
				for (const grant of g.filter((x) => x.granteeType === 'team'))
					sizes.set(
						grant.granteeId,
						(
							await proven(() =>
								listTeamMembers(grant.granteeId)
							).catch(() => [])
						).length
					);
				setGrants(g);
				setMembers(m);
				setPeople(p);
				setTeamSizes(sizes);
			} catch (e) {
				setError((now) => now || errorMessage(e));
			} finally {
				setBusy(false);
			}
		},
		[id, orgId]
	);
	useEffect(() => void run(async () => {}), [run]);

	const candidates = useMemo(
		() =>
			shareCandidates({
				orgId,
				members,
				people,
				teams,
				grants,
				me: useSessionStore().user?.id,
				allMembers: t('share.allMembers'),
			}),
		[orgId, members, people, teams, grants]
	);
	const found = matching(candidates, query);

	if (!entry) return null;

	const teamName = (g: ItemGrantDto) =>
		teams.find((x) => x.id === g.granteeId)?.kind === 'all'
			? t('share.allMembers')
			: (g.name ?? t('share.team'));
	const grantName = (g: ItemGrantDto) =>
		g.granteeType === 'team' ? teamName(g) : g.name || g.email || '';
	const size = (g: ItemGrantDto) => {
		const n = teamSizes.get(g.granteeId);
		if (n === undefined) return t('share.team');
		return n === 1
			? t('share.memberOne')
			: t('share.members', { count: String(n) });
	};

	async function revoke(g: ItemGrantDto) {
		setOpen(null);
		const yes = await confirm({
			title: t('share.revokeTitle'),
			description: t('share.revokeBody', { name: grantName(g) }),
			confirmLabel: t('share.revoke'),
			cancelLabel: t('share.cancel'),
			status: 'danger',
		});
		if (!yes) return;
		// The store loads again, which starts the item's new key.
		await run(() => items.revokeItemGrant(id, g.id));
	}

	const openKey = open && grantKey(open, { members, people, teams });

	return (
		<View className="flex-1 bg-bg">
			<ScreenHeader
				title={t('share.title', { title: entry.item.title })}
			/>
			<ScrollView
				contentContainerClassName="gap-4 px-4 pt-2"
				contentContainerStyle={{ paddingBottom: bottom + 20 }}
				keyboardShouldPersistTaps="handled"
			>
				<View className="h-12 flex-row items-center gap-2 rounded-[10px] border border-line-strong bg-bg px-3">
					<Search size={18} color={muted} />
					<TextInput
						aria-label={t('share.search')}
						placeholder={t('share.search')}
						placeholderTextColor={muted}
						value={query}
						onChangeText={setQuery}
						autoCapitalize="none"
						autoCorrect={false}
						className="flex-1 font-sans text-base text-fg"
						testID="share-search"
					/>
				</View>
				{!!error && (
					<Text className="text-danger" testID="share-error">
						{error}
					</Text>
				)}
				{!!query.trim() &&
					(found.length ? (
						<CardGroup
							title={t('share.found')}
							testID="share-found"
						>
							{found.map((c) => (
								<PersonRow
									key={c.id}
									name={
										c.type === 'team' ? undefined : c.name
									}
									icon={c.type === 'team' ? Users : undefined}
									title={c.name}
									subtitle={c.email ?? t('share.team')}
									onPress={() => {
										setRole('read');
										setPicked(c);
									}}
									testID={`candidate-${c.email ?? c.id}`}
								/>
							))}
						</CardGroup>
					) : (
						<Text variant="muted" className="px-1">
							{t('share.nobody')}
						</Text>
					))}
				{grants.length ? (
					<CardGroup title={t('share.with')} testID="share-grants">
						{grants.map((g) => (
							<PersonRow
								key={g.id}
								name={
									g.granteeType === 'team'
										? undefined
										: grantName(g)
								}
								icon={
									g.granteeType === 'team' ? Users : undefined
								}
								title={grantName(g)}
								subtitle={
									g.granteeType === 'team'
										? size(g)
										: t('share.since', {
												date: formatDay(
													g.createdAt,
													locale
												),
											})
								}
								trailing={
									<Button
										variant="text"
										disabled={busy}
										onPress={() => setOpen(g)}
										testID={`grant-${g.email ?? g.granteeId}`}
									>
										{roleText(g.role)}
									</Button>
								}
							/>
						))}
					</CardGroup>
				) : (
					<Text variant="muted" className="px-1" testID="share-none">
						{t('share.none')}
					</Text>
				)}
				<CardGroup title={t('share.outside')}>
					<LinkRow
						icon={Send}
						label={t('share.noAccount')}
						onPress={() =>
							router.push({
								pathname: '/send',
								params: { title: entry.item.title },
							})
						}
						testID="share-send"
					/>
				</CardGroup>
				<Text variant="muted" className="px-1 text-[13px] leading-5">
					{t('share.note')}
				</Text>
			</ScrollView>
			<Drawer
				open={!!picked}
				onOpenChange={(now) => !now && setPicked(null)}
				title={picked ? t('share.addFor', { name: picked.name }) : ''}
			>
				{picked && (
					<View className="gap-3" testID="share-add-sheet">
						{picked.key ? (
							<>
								<Text className="text-[15px] leading-[22px]">
									{t('share.compare', { name: picked.name })}
								</Text>
								<View className="rounded-xl border border-line bg-bg-2 px-3.5 py-2.5">
									<Fingerprint publicKey={picked.key} />
								</View>
							</>
						) : (
							<Text variant="muted">{t('share.noKey')}</Text>
						)}
						<Text className="font-sans-medium text-[13px]">
							{t('share.role')}
						</Text>
						<View>
							{(['read', 'write'] as const).map((r) => (
								<Choice
									key={r}
									label={roleText(r)}
									chosen={role === r}
									onPress={() => setRole(r)}
									testID={`share-role-${r}`}
								/>
							))}
						</View>
						<Button
							size="lg"
							block
							disabled={!picked.key}
							loading={busy}
							onPress={() => {
								const target = picked;
								setPicked(null);
								setQuery('');
								void run(() =>
									items.shareItem(
										id,
										{
											granteeType: target.type,
											granteeId: target.id,
										},
										role
									)
								);
							}}
							testID="share-confirm"
						>
							{t('share.add')}
						</Button>
					</View>
				)}
			</Drawer>
			<Drawer
				open={!!open}
				onOpenChange={(now) => !now && setOpen(null)}
				title={open ? grantName(open) : ''}
			>
				{open && openKey && (
					<View className="gap-3" testID="share-grant-sheet">
						{openKey.changed ? (
							<Text className="text-warn">
								{t('share.keyChanged')}
							</Text>
						) : openKey.publicKey ? (
							<View className="rounded-xl border border-line bg-bg-2 px-3.5 py-2.5">
								<Fingerprint publicKey={openKey.publicKey} />
							</View>
						) : null}
						<View>
							{(['read', 'write'] as const).map((r) => (
								<Choice
									key={r}
									label={roleText(r)}
									chosen={open.role === r}
									onPress={() => {
										const g = open;
										setOpen(null);
										if (r !== g.role)
											void run(() =>
												proven(() =>
													updateItemGrant(id, g.id, r)
												)
											);
									}}
									testID={`grant-role-${r}`}
								/>
							))}
						</View>
						<Button
							size="lg"
							block
							variant="soft"
							color="danger"
							onPress={() => void revoke(open)}
							testID="grant-revoke"
						>
							{t('share.revoke')}
						</Button>
					</View>
				)}
			</Drawer>
		</View>
	);
}
