import {
	Alert,
	Button,
	EmptyState,
	IconButton,
	Spinner,
	Text,
} from '@wirecore/wirelayer-native';
import { useHealthStore } from '@wirevault/client/stores/health';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { router } from 'expo-router';
import { ChevronDown, KeyRound, Plus, Search } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, SectionList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColor } from '../../../components/ui/useColor';
import { ItemRow } from '../../../components/vault/ItemRow';
import { PendingBanner } from '../../../components/vault/PendingBanner';
import { VaultSwitch } from '../../../components/vault/VaultSwitch';
import { t, useLocale } from '../../../i18n';
import { compat } from '../../../lib/compat';
import { writableVaults } from '../../../lib/editing';
import { perf } from '../../../lib/perf';
import { leakedItems } from '../../../lib/security';
import { useStore, useStoreVersion } from '../../../lib/storeBridge';
import { loadVault, selectLists, vaultData } from '../../../lib/vaultData';
import {
	inScope,
	itemSubtitle,
	scopeName,
	sections,
	type Scope,
} from '../../../lib/vaultList';

const selectResults = (h: ReturnType<typeof useHealthStore>) => h.results;
const selectState = (d: typeof vaultData) => d.state;
const selectReadOnly = (c: typeof compat) => c.readOnly;

type Row = { entry: DecryptedItem; first: boolean; last: boolean };

/// M-Tresor (light and dark from the tokens) and M-Leer: the items of the
/// chosen scope, the last used first; the title opens M-Tresor-wechseln.
export default function VaultTab() {
	const locale = useLocale();
	const { top } = useSafeAreaInsets();
	const items = useItemsStore();
	const version = useStoreVersion(items, selectLists);
	const results = useStore(useHealthStore(), selectResults);
	const state = useStore(vaultData, selectState);
	const readOnly = useStore(compat, selectReadOnly);
	const [scope, setScope] = useState<Scope>({ kind: 'all' });
	const [switching, setSwitching] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const muted = useColor('text-muted');

	// A vault or folder that is gone falls back to all items.
	const named = scopeName(items, scope);
	const current: Scope =
		(scope.kind === 'vault' || scope.kind === 'folder') && named === null
			? { kind: 'all' }
			: scope;
	const title =
		current.kind === 'all'
			? t('vault.all')
			: current.kind === 'favorites'
				? t('vault.favorites')
				: current.kind === 'shared'
					? t('vault.shared')
					: named!;
	const scopeKey =
		current.kind === 'vault' || current.kind === 'folder'
			? `${current.kind}:${current.id}`
			: current.kind;

	const total = useMemo(
		() => [...items.items.values()].filter((e) => !e.deletedAt).length,
		// `version` tracks the store.
		[version]
	);
	const data = useMemo(() => {
		const { recent, rest } = sections(inScope(items, current), items.metas);
		const rows = (list: DecryptedItem[]): Row[] =>
			list.map((entry, i) => ({
				entry,
				first: i === 0,
				last: i === list.length - 1,
			}));
		return [
			{ key: 'recent', title: t('vault.recent'), data: rows(recent) },
			{ key: 'rest', title: t('vault.rest'), data: rows(rest) },
		].filter((s) => s.data.length);
		// `version` tracks the store.
	}, [version, scopeKey, locale]);
	const leaked = useMemo(() => leakedItems(results), [results]);
	// The large-vault measurement ends at the first list with items.
	const reported = useRef(false);
	useEffect(() => {
		if (reported.current || state !== 'done' || !data.length) return;
		reported.current = true;
		perf.mark('list');
		perf.report();
	}, [state, data]);

	async function refresh() {
		setRefreshing(true);
		await loadVault();
		setRefreshing(false);
	}

	const empty = state === 'done' && total === 0;
	// M-Typauswahl, into the vault the list shows if it is one.
	const canCreate = !readOnly && writableVaults(items.vaults).length > 0;
	const create = () =>
		router.push({
			pathname: '/new',
			params: current.kind === 'vault' ? { vault: current.id } : {},
		});
	const header = (
		<View
			className="flex-row items-center gap-2 pb-2 pl-5 pr-3"
			style={{ paddingTop: top + 8 }}
		>
			<Pressable
				role="button"
				aria-label={`${title}, ${t('vault.switch')}`}
				disabled={empty}
				onPress={() => setSwitching(true)}
				className="min-h-11 flex-1 flex-row items-center gap-1"
				testID="vault-switch"
			>
				<Text
					role="heading"
					numberOfLines={1}
					className="shrink font-sans-bold text-[28px] tracking-[-1.1px]"
				>
					{title}
				</Text>
				{!empty && <ChevronDown size={22} color={muted} />}
			</Pressable>
			{canCreate && (
				<IconButton
					icon={Plus}
					label={t('vault.new')}
					variant="primary"
					size="lg"
					onPress={create}
					testID="vault-new"
				/>
			)}
		</View>
	);

	if (empty)
		return (
			<View className="flex-1 bg-bg">
				{header}
				<View className="px-4">
					<PendingBanner />
				</View>
				<EmptyState
					className="flex-1 justify-center px-6"
					icon={KeyRound}
					title={t('vault.emptyTitle')}
					description={t('vault.emptyText')}
					headingLevel={2}
					actions={
						canCreate && (
							<Button
								size="lg"
								leadingIcon={Plus}
								onPress={create}
								testID="vault-create"
							>
								{t('vault.create')}
							</Button>
						)
					}
					testID="vault-empty"
				/>
			</View>
		);

	return (
		<View className="flex-1 bg-bg">
			{header}
			<SectionList
				sections={data}
				keyExtractor={(row) => row.entry.id}
				contentContainerClassName="px-4 pb-5 pt-2"
				refreshControl={
					<RefreshControl
						refreshing={refreshing}
						onRefresh={() => void refresh()}
					/>
				}
				ListHeaderComponent={
					<View className="gap-4 pb-4">
						<PendingBanner />
						<Pressable
							role="button"
							aria-label={t('vault.search')}
							onPress={() => router.push('/search')}
							className="h-[46px] flex-row items-center gap-2.5 rounded-xl border border-line-strong px-3.5"
							testID="vault-search"
						>
							<Search size={18} color={muted} />
							<Text variant="muted" className="text-base">
								{t('vault.search')}
							</Text>
						</Pressable>
						{state === 'failed' && (
							<Alert status="danger" variant="simple">
								{t('vault.loadFailed')}
							</Alert>
						)}
						{state === 'failed' && (
							<Button
								variant="secondary"
								onPress={() => void refresh()}
							>
								{t('vault.retry')}
							</Button>
						)}
						{state === 'loading' && <Spinner />}
						{state === 'done' && !data.length && (
							<Text variant="muted" className="px-1">
								{t('vault.emptyScope')}
							</Text>
						)}
					</View>
				}
				renderSectionHeader={({ section }) => (
					<Text
						role="heading"
						variant="muted"
						className="px-1 pb-2 font-sans-semibold text-[13px]"
					>
						{section.title}
					</Text>
				)}
				renderSectionFooter={() => <View className="h-4" />}
				stickySectionHeadersEnabled={false}
				renderItem={({ item: row }) => (
					<View
						className={`overflow-hidden border-x border-line bg-card ${row.first ? 'rounded-t-2xl border-t' : ''} ${row.last ? 'rounded-b-2xl border-b' : ''}`}
					>
						{!row.first && <View className="ml-4 h-px bg-line" />}
						<ItemRow
							entry={row.entry}
							subtitle={itemSubtitle(row.entry)}
							leaked={leaked.has(row.entry.id)}
							shared={items.shared.has(row.entry.id)}
						/>
					</View>
				)}
				testID="vault-list"
			/>
			<VaultSwitch
				open={switching}
				current={current}
				onClose={() => setSwitching(false)}
				onChoose={(next) => {
					setScope(next);
					setSwitching(false);
				}}
			/>
		</View>
	);
}
