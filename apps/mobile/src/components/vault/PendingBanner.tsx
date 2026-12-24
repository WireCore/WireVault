import { Button, Text, confirm } from '@wirecore/wirelayer-native';
import { useItemsStore } from '@wirevault/client/stores/items';
import { router } from 'expo-router';
import { CloudOff, GitMerge, TriangleAlert } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import { t, useLocale } from '../../i18n';
import { offline } from '../../lib/offline';
import { useStore, useStoreVersion } from '../../lib/storeBridge';
import { useColor } from '../ui/useColor';

type Items = ReturnType<typeof useItemsStore>;
const selectPending = (s: Items) => s.pending;
const selectConflicts = (s: Items) => s.conflicts;
const selectOffline = (o: typeof offline) => o.on;
const selectSynced = (o: typeof offline) => o.syncedAt;

/// M-Offline's note under the vault's title: offline since when and how
/// many changes wait; online, changes the server refused (the desktop
/// app's "Verwerfen"), and items merged with a change made elsewhere
/// (M-Konflikt).
export function PendingBanner() {
	const locale = useLocale();
	const items = useItemsStore();
	const pending = useStore(items, selectPending);
	useStoreVersion(items, selectConflicts);
	const on = useStore(offline, selectOffline);
	const syncedAt = useStore(offline, selectSynced);
	const info = useColor('text-info');
	const warn = useColor('text-warn');
	const refused = on ? [] : pending.filter((e) => e.error);
	const count = pending.length;
	const time = new Date(syncedAt).toLocaleTimeString(locale, {
		hour: '2-digit',
		minute: '2-digit',
	});
	const waiting =
		count === 1
			? t('offline.waitingOne')
			: t('offline.waiting', { count: String(count) });
	const text = on
		? [
				syncedAt ? t('offline.since', { time }) : t('offline.title'),
				count ? waiting : '',
			]
				.filter(Boolean)
				.join(' ')
		: refused.length
			? t('offline.refused', { count: String(refused.length) })
			: waiting;
	return (
		<View className="gap-2">
			{(on || count > 0) && (
				<View
					className={`flex-row items-center gap-2.5 rounded-xl px-3.5 py-3 ${refused.length ? 'bg-warn/10' : 'bg-info/10'}`}
					testID="pending-banner"
				>
					{refused.length ? (
						<TriangleAlert size={18} color={warn} />
					) : (
						<CloudOff size={18} color={info} />
					)}
					<Text className="flex-1 text-sm leading-5">{text}</Text>
					{refused.length > 0 && (
						<Button
							size="sm"
							variant="secondary"
							onPress={() =>
								void (async () => {
									const yes = await confirm({
										title: t('offline.discardTitle'),
										description: t('offline.discardText'),
										confirmLabel: t('offline.discard'),
										cancelLabel: t('edit.cancel'),
										status: 'danger',
									});
									if (!yes) return;
									for (const e of refused)
										await items.discardPending(e.id);
								})().catch(() => {})
							}
							testID="pending-discard"
						>
							{t('offline.discard')}
						</Button>
					)}
				</View>
			)}
			{[...items.conflicts.keys()].map((id) => (
				<Pressable
					key={id}
					role="button"
					onPress={() => router.push(`/conflict/${id}`)}
					className="flex-row items-center gap-2.5 rounded-xl bg-warn/10 px-3.5 py-3"
					testID="conflict-notice"
				>
					<GitMerge size={18} color={warn} />
					<Text className="flex-1 text-sm leading-5">
						{t('conflict.notice', {
							title:
								items.items.get(id)?.item.title ||
								t('disconnect.untitled'),
						})}
					</Text>
				</Pressable>
			))}
		</View>
	);
}
