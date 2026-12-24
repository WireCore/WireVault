import { Button, IconButton, Spinner, Text } from '@wirecore/wirelayer-native';
import { useItemsStore } from '@wirevault/client/stores/items';
import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
import { str } from '@wirevault/ui/itemText';
import { router, useLocalSearchParams } from 'expo-router';
import { Check, ChevronLeft, Eye, EyeOff } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText } from '../../../components/edit/FieldEditor';
import { CardGroup } from '../../../components/ui/CardGroup';
import { useColor } from '../../../components/ui/useColor';
import { t, useLocale } from '../../../i18n';
import { compat } from '../../../lib/compat';
import { canEdit, versionDiff } from '../../../lib/editing';
import { formatDay, plainText } from '../../../lib/itemView';
import { useStore, useStoreVersion } from '../../../lib/storeBridge';
import { typeText } from '../../../lib/typeText';
import { selectLists } from '../../../lib/vaultData';

type Version = { revision: number; createdAt: string; item: ItemJs };
const selectReadOnly = (c: typeof compat) => c.readOnly;
// Secrets and structured values stay hidden until asked for; a passkey
// shows only whom it is for.
const SECRET = ['concealed', 'totp', 'sshKey'];

/// M-Verlauf: the current version and the older ones (newest first); an
/// older one shows what is different in it and can be restored.
export default function History() {
	const locale = useLocale();
	const { id } = useLocalSearchParams<{ id: string }>();
	const { top, bottom } = useSafeAreaInsets();
	const items = useItemsStore();
	useStoreVersion(items, selectLists);
	const readOnly = useStore(compat, selectReadOnly);
	const entry = items.items.get(id);
	const [versions, setVersions] = useState<Version[] | null>(null);
	const [chosen, setChosen] = useState<number | null>(null);
	const [revealed, setRevealed] = useState(new Set<string>());
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const revision = entry?.revision;

	useEffect(() => {
		let live = true;
		setVersions(null);
		void items
			.history(id)
			.then((list) => {
				if (!live) return;
				setVersions(list);
				setChosen(list[0]?.revision ?? null);
			})
			.catch((e: unknown) => live && setError(errorText(e)));
		return () => {
			live = false;
		};
		// Again after a restore (a new revision).
	}, [id, revision]);

	useEffect(() => {
		if (!entry || entry.deletedAt) router.back();
	}, [entry]);
	if (!entry) return null;

	const { fieldLabel } = typeText(entry.item.type, entry.vaultId, locale);
	const version = versions?.find((v) => v.revision === chosen);
	const diffs = version ? versionDiff(version.item, entry.item) : [];
	const day = (iso: string | undefined) =>
		iso ? formatDay(iso, locale) : '';
	const label = (f: FieldJs) =>
		f.id === 'title' && f.label === null ? t('edit.name') : fieldLabel(f);

	async function restore() {
		if (!version) return;
		setBusy(true);
		setError('');
		try {
			const saved = await items.restoreVersion(id, version.revision);
			if (saved.conflicts?.length) {
				items.conflicts.set(id, saved.conflicts);
				router.replace(`/conflict/${id}`);
			} else router.back();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<View className="flex-1 bg-bg">
			<View
				className="flex-row items-center gap-1 pb-1 pl-1 pr-2"
				style={{ paddingTop: top + 6 }}
			>
				<IconButton
					icon={ChevronLeft}
					label={t('item.back')}
					variant="text"
					size="lg"
					onPress={() => router.back()}
				/>
				<Text
					role="heading"
					numberOfLines={1}
					className="flex-1 font-sans-semibold text-[17px]"
				>
					{t('history.title', { title: entry.item.title })}
				</Text>
			</View>
			<ScrollView
				contentContainerClassName="gap-5 px-4 pt-2"
				contentContainerStyle={{ paddingBottom: 24 }}
				testID="history"
			>
				{!!error && <Text className="text-danger">{error}</Text>}
				{!versions && !error && <Spinner />}
				{versions && (
					<CardGroup>
						<VersionRow
							title={t('history.current', {
								revision: String(entry.revision),
							})}
							date={day(entry.editedAt ?? entry.updatedAt)}
						/>
						{versions.map((v) => (
							<VersionRow
								key={v.revision}
								title={t('history.version', {
									revision: String(v.revision),
								})}
								date={day(v.createdAt)}
								pressed={v.revision === chosen}
								onPress={() => {
									setChosen(v.revision);
									setRevealed(new Set());
								}}
							/>
						))}
					</CardGroup>
				)}
				{versions && !versions.length && (
					<Text variant="muted" className="px-1">
						{t('history.empty')}
					</Text>
				)}
				{version && (
					<CardGroup
						title={t('history.different', {
							revision: String(version.revision),
						})}
						testID="history-diff"
					>
						{diffs.length ? (
							diffs.map((d) => (
								<DiffRow
									key={d.id}
									label={label(d.field)}
									text={
										d.kind === 'removed'
											? '–'
											: d.field.type === 'sshKey'
												? ((
														d.field.value as {
															fingerprint?: string;
														} | null
													)?.fingerprint ?? '')
												: (plainText(d.field, locale) ??
													str(d.field))
									}
									secret={
										d.kind !== 'removed' &&
										SECRET.includes(d.field.type)
									}
									shown={revealed.has(d.id)}
									onReveal={() =>
										setRevealed((r) => {
											const next = new Set(r);
											if (!next.delete(d.id))
												next.add(d.id);
											return next;
										})
									}
								/>
							))
						) : (
							<Text variant="muted" className="p-4">
								{t('history.same')}
							</Text>
						)}
					</CardGroup>
				)}
			</ScrollView>
			{version && canEdit(items, entry, readOnly) && (
				<View
					className="border-t border-line px-4 pt-3"
					style={{ paddingBottom: bottom + 12 }}
				>
					<Button
						size="lg"
						block
						loading={busy}
						onPress={() => void restore()}
						testID="history-restore"
					>
						{t('history.restore', {
							revision: String(version.revision),
						})}
					</Button>
				</View>
			)}
		</View>
	);
}

function VersionRow({
	title,
	date,
	pressed,
	onPress,
}: {
	title: string;
	date: string;
	pressed?: boolean;
	onPress?: () => void;
}) {
	const fg = useColor('text-fg');
	return (
		<Pressable
			role="button"
			aria-pressed={!!pressed}
			disabled={!onPress}
			onPress={onPress}
			className="min-h-14 flex-row items-center gap-3 px-4 py-2.5"
			testID={`version-${title}`}
		>
			<View className="flex-1 gap-0.5">
				<Text className="font-sans-semibold text-[15px]">{title}</Text>
				<Text variant="muted" className="text-[13px]">
					{date}
				</Text>
			</View>
			{pressed && <Check size={18} color={fg} />}
		</Pressable>
	);
}

function DiffRow({
	label,
	text,
	secret,
	shown,
	onReveal,
}: {
	label: string;
	text: string;
	secret: boolean;
	shown: boolean;
	onReveal: () => void;
}) {
	return (
		<View
			className="min-h-16 flex-row items-center gap-1 py-[9px] pl-4 pr-1.5"
			testID={`diff-${label}`}
		>
			<View className="flex-1 gap-0.5">
				<Text variant="muted" className="text-[13px]">
					{label}
				</Text>
				{secret && !shown ? (
					<View className="flex-row items-center gap-2">
						<Text
							aria-label={t('history.hidden')}
							className="font-mono text-sm"
						>
							••••••••
						</Text>
						<Text className="rounded-full bg-line px-2 font-mono text-[11px]">
							{t('history.changed')}
						</Text>
					</View>
				) : (
					<Text
						className={secret ? 'font-mono text-sm' : 'text-base'}
					>
						{text}
					</Text>
				)}
			</View>
			{secret && (
				<IconButton
					icon={shown ? EyeOff : Eye}
					label={t(shown ? 'history.hideOld' : 'history.showOld', {
						label,
					})}
					variant="text"
					size="lg"
					onPress={onReveal}
				/>
			)}
		</View>
	);
}
