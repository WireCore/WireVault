import { Avatar, Button, Drawer, Text } from '@wirecore/wirelayer-native';
import type { PendingEntry } from '@wirevault/client/lib/pendingQueue';
import { useItemsStore } from '@wirevault/client/stores/items';
import { View } from 'react-native';
import { t, useLocale, type Locale } from '../i18n';

// When a waiting change was made: its id is a UUIDv7, whose first 48 bits
// are the milliseconds.
const madeAt = (entry: PendingEntry, locale: Locale) =>
	new Date(
		parseInt(entry.id.replace(/-/g, '').slice(0, 12), 16)
	).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

/// M-Trennen: changes that are not on the server yet would be lost. Asked
/// before disconnecting, and before another account replaces this one.
export function PendingSheet({
	entries,
	busy,
	onStay,
	onDiscard,
}: {
	entries: PendingEntry[] | null;
	busy?: boolean;
	onStay: () => void;
	onDiscard: () => void;
}) {
	const locale = useLocale();
	// Titles only while the vault is open; otherwise "Eintrag".
	const titleOf = (id: string) =>
		useItemsStore().items.get(id)?.item.title || t('disconnect.untitled');
	return (
		<Drawer
			open={!!entries}
			onOpenChange={(open) => !open && onStay()}
			title={t('disconnect.label')}
			closable={false}
		>
			{entries && (
				<View className="gap-4" testID="pending-sheet">
					<Text
						role="heading"
						className="font-sans-bold text-xl leading-[25px] tracking-[-0.6px]"
					>
						{entries.length === 1
							? t('disconnect.titleOne')
							: t('disconnect.title', {
									count: String(entries.length),
								})}
					</Text>
					<Text
						variant="muted"
						className="text-[15px] leading-[22px]"
					>
						{t('disconnect.text')}
					</Text>
					<View>
						{entries.map((entry, i) => (
							<View
								key={entry.id}
								className={`flex-row items-center gap-3 py-[11px] ${i < entries.length - 1 ? 'border-b border-line' : ''}`}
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
						disabled={busy}
						onPress={onStay}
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
						onPress={onDiscard}
						testID="disconnect-discard"
					>
						{t('disconnect.discard')}
					</Button>
				</View>
			)}
		</Drawer>
	);
}
