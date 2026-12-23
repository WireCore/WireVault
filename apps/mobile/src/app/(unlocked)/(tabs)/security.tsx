import { Alert, IconButton, Spinner, Text } from '@wirecore/wirelayer-native';
import { useHealthStore } from '@wirevault/client/stores/health';
import { useItemsStore } from '@wirevault/client/stores/items';
import { RefreshCw } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { CardGroup } from '../../../components/ui/CardGroup';
import { TabHeader } from '../../../components/ui/TabHeader';
import { ItemRow } from '../../../components/vault/ItemRow';
import { t, useLocale, type TextKey } from '../../../i18n';
import { securityReport, type Detail } from '../../../lib/security';
import { useStore, useStoreVersion } from '../../../lib/storeBridge';
import { useSeconds } from '../../../lib/useTotp';
import { checkHealth, selectLists, vaultData } from '../../../lib/vaultData';
import { itemSubtitle } from '../../../lib/vaultList';

type Health = ReturnType<typeof useHealthStore>;
const selectHealth = (h: Health) => [
	h.results,
	h.running,
	h.progress,
	h.disabled,
];
const selectState = (d: typeof vaultData) => d.state;
const selectChecked = (d: typeof vaultData) => d.checkedAt;

const HEADINGS = {
	leaked: 'security.leakedHeading',
	exposed: 'security.exposedHeading',
	weak: 'security.weakHeading',
	reused: 'security.reusedHeading',
	expiring: 'security.expiringHeading',
	stale: 'security.staleHeading',
	twoFactor: 'security.twoFactorHeading',
} as const;

const detailText = (d: Detail) =>
	!d
		? null
		: 'count' in d
			? d.key === 'breach'
				? t('security.breach')
				: t('security.breaches', { count: String(d.count) })
			: t(`security.${d.key}` as TextKey, { date: d.date });

/// M-Sicherheit: the vault health of the client, checked on this device
/// once the vault is loaded and on request.
export default function SecurityTab() {
	const locale = useLocale();
	const health = useHealthStore();
	const items = useItemsStore();
	useStoreVersion(health, selectHealth);
	const version = useStoreVersion(items, selectLists);
	const state = useStore(vaultData, selectState);
	const checkedAt = useStore(vaultData, selectChecked);
	const now = useSeconds();
	const [failed, setFailed] = useState(false);

	async function check() {
		setFailed(false);
		try {
			await checkHealth();
		} catch {
			setFailed(true);
		}
	}
	// The first time the tab opens with the vault loaded.
	useEffect(() => {
		if (state === 'done' && !health.results && !health.running)
			void check();
	}, [state]);

	const report = useMemo(
		() =>
			securityReport({
				results: health.results,
				exposed: health.exposed(),
				stale: health.stale(),
				items: items.items,
				vaults: items.vaults,
				locale,
			}),
		// `version` tracks the items, the results are a new object per run.
		[version, health.results, locale]
	);
	const minutes = Math.floor((now * 1000 - checkedAt) / 60_000);
	const checked = !checkedAt
		? undefined
		: minutes < 1
			? t('security.checkedNow')
			: minutes === 1
				? t('security.checkedOne')
				: t('security.checked', { minutes: String(minutes) });

	return (
		<View className="flex-1 bg-bg">
			<TabHeader
				title={t('security.title')}
				subtitle={
					health.running
						? t('security.running', {
								done: String(health.progress.done),
								total: String(health.progress.total),
							})
						: checked
				}
				action={
					<IconButton
						icon={RefreshCw}
						label={t('security.rerun')}
						variant="text"
						size="lg"
						loading={health.running}
						// IconButton only sets aria-busy while loading; Android kept
						// "busy" once it was set (WIRELAYER-LUECKEN.md).
						aria-busy={health.running}
						onPress={() => void check()}
						testID="security-rerun"
					/>
				}
			/>
			<ScrollView
				contentContainerClassName="gap-4 px-4 pb-5 pt-2"
				testID="security-report"
			>
				{failed && (
					<Alert status="danger" variant="simple">
						{t('security.failed')}
					</Alert>
				)}
				{health.disabled && (
					<Alert status="info" variant="simple">
						{t('security.off')}
					</Alert>
				)}
				{!!health.results?.unchecked && (
					<Alert status="warn" variant="simple">
						{t('security.unchecked', {
							count: String(health.results.unchecked),
						})}
					</Alert>
				)}
				{health.results ? (
					<View className="flex-row gap-2">
						{(['leaked', 'weak', 'reused'] as const).map((key) => (
							<View
								key={key}
								className="flex-1 rounded-2xl border border-line bg-card px-3.5 py-3"
								testID={`count-${key}`}
							>
								<Text
									className={`font-sans-bold text-[28px] ${key === 'leaked' ? 'text-danger' : 'text-warn'}`}
								>
									{report.counts[key]}
								</Text>
								<Text variant="muted" className="text-[13px]">
									{t(`security.${key}`)}
								</Text>
							</View>
						))}
					</View>
				) : (
					health.running && <Spinner />
				)}
				{report.sections.map((s) => (
					<CardGroup
						key={s.key}
						title={t(HEADINGS[s.key])}
						testID={`section-${s.key}`}
					>
						{s.rows.map(({ id, detail }) => {
							const entry = items.items.get(id)!;
							return (
								<ItemRow
									key={id}
									entry={entry}
									subtitle={
										detailText(detail) ??
										itemSubtitle(entry)
									}
								/>
							);
						})}
					</CardGroup>
				))}
				{health.results && !report.sections.length && (
					<Text variant="muted" className="px-1">
						{t('security.none')}
					</Text>
				)}
			</ScrollView>
		</View>
	);
}
