import {
	Alert,
	Badge,
	Button,
	IconButton,
	Text,
} from '@wirecore/wirelayer-native';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { fold } from '@wirevault/ui/itemText';
import { Plus, Search, Timer, X } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import {
	KeyboardAvoidingView,
	Pressable,
	ScrollView,
	TextInput,
	View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { autofill } from '../../../modules/autofill';
import { t, useLocale } from '../../i18n';
import {
	allowed,
	fillOf,
	matchesFor,
	requester,
	targetOf,
	urlsOf,
	type FillRequest,
} from '../../lib/autofill';
import { copySecret, markUsed } from '../../lib/copy';
import { useStoreVersion } from '../../lib/storeBridge';
import { formatCode } from '../../lib/totp';
import { useTotp } from '../../lib/useTotp';
import { loadVault, selectLists } from '../../lib/vaultData';
import { itemSubtitle } from '../../lib/vaultList';
import { Logo } from '../ui/Logo';
import { useColor } from '../ui/useColor';
import { ItemTile } from '../vault/ItemTile';

export type SheetProps = FillRequest & {
	label?: string | null;
	// Label and package (Matching.appName), for "Anfrage von …".
	appName?: string | null;
	// On the passkeys' privileged list (the service checked its signing key).
	knownBrowser?: boolean;
};

/// M-Autofill: the logins that fit the requesting site or app (lib/autofill),
/// the last used marked "zuletzt"; a tap fills the form (and copies the
/// login's TOTP code for 30 seconds). "Suchen" filters the list; for an app
/// without a match it searches every login not vetoed by a "never" URL (the
/// user is asked instead of a fill). "Neu anlegen" opens M-Neu in the app with the site.
export function FillSheet({ label, ...request }: SheetProps) {
	useLocale();
	const { bottom } = useSafeAreaInsets();
	const items = useItemsStore();
	const version = useStoreVersion(items, selectLists);
	const muted = useColor('text-muted');
	const fg = useColor('text-fg');
	const [query, setQuery] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const { webDomain, scheme, browser } = request;
	const app = request.package;
	const target = useMemo(
		() => targetOf({ webDomain, scheme, package: app, browser }),
		[webDomain, scheme, app, browser]
	);
	// The newest items, also after an unlock here.
	useEffect(() => void loadVault(), []);
	// The service offers no sheet without a target; nothing to show then.
	useEffect(() => {
		if (!target) autofill?.cancel();
	}, [target]);
	// `version` tracks the store.
	const matches = useMemo(
		() =>
			target ? matchesFor(target, items.items.values(), items.metas) : [],
		[target, version]
	);
	const asking = target?.kind === 'app' && query !== null;
	const pool = useMemo(
		() =>
			asking && target
				? matchesFor(target, items.items.values(), items.metas, true)
				: matches,
		[asking, matches, target, version]
	);
	const needle = fold((query ?? '').trim());
	const list = needle
		? pool.filter((e) =>
				fold(`${e.item.title} ${itemSubtitle(e)}`).includes(needle)
			)
		: pool;
	const coded = matches.find((e) => fillOf(e.item).totp);
	const recent = matches.find((e) => items.metas.get(e.id)?.lastUsedAt)?.id;

	if (!target) return null;
	const site =
		target.kind === 'web' ? target.host : (label ?? target.package);
	const from = requester(target, request);

	async function pick(entry: DecryptedItem) {
		if (!target || !autofill) return;
		setFailed(false);
		const { username, password, totp } = fillOf(entry.item);
		const urls = urlsOf(entry.item);
		const asked = target.kind === 'app' && !matches.includes(entry);
		if (!allowed(target, urls) && !asked) return setFailed(true);
		const code = totp
			? await cryptoApi
					.totpCode(totp, Math.floor(Date.now() / 1000))
					.then(
						(c) => c.code,
						() => ''
					)
			: '';
		const filled = autofill.fill(
			username,
			password,
			urls.map((u) => u.value),
			urls.map((u) => u.match ?? null),
			asked
		);
		if (!filled) return setFailed(true);
		// Right away, while the sheet still shows (the fill closes it on the
		// UI thread): Android starts the clipboard's clear only for a visible
		// app.
		if (code) copySecret(code, entry);
		else markUsed(entry);
	}

	return (
		<KeyboardAvoidingView
			behavior="padding"
			className="flex-1 justify-end"
			style={{ backgroundColor: 'rgba(0, 0, 0, 0.6)' }}
		>
			<Pressable
				className="flex-1"
				aria-label={t('autofill.close')}
				onPress={() => autofill?.cancel()}
			/>
			<View
				role="dialog"
				aria-label={t('autofill.dialog')}
				className="gap-4 rounded-t-3xl bg-card px-4 pt-2.5"
				style={{ paddingBottom: bottom + 34 }}
				testID="fill-sheet"
			>
				<View
					aria-hidden
					className="h-1 w-9 self-center rounded-full bg-line-2"
				/>
				<View className="flex-row items-center gap-2.5">
					<Logo size={36} />
					<View className="flex-1">
						<Text
							role="heading"
							className="font-sans-semibold text-[17px]"
							testID="fill-title"
						>
							{t('autofill.title', { site })}
						</Text>
						{from && (
							<Text
								className="font-sans-semibold text-[13px] leading-[19.5px] text-warn"
								testID="fill-from"
							>
								{t('autofill.from', { app: from })}
							</Text>
						)}
						<Text
							variant="muted"
							className="text-[13px] leading-[19.5px]"
							testID="fill-count"
						>
							{matches.length === 1
								? t('autofill.countOne')
								: t('autofill.count', {
										count: String(matches.length),
									})}
						</Text>
					</View>
					<IconButton
						icon={X}
						label={t('autofill.close')}
						variant="text"
						size="lg"
						onPress={() => autofill?.cancel()}
						testID="fill-close"
					/>
				</View>
				{query !== null && (
					<View className="h-12 flex-row items-center gap-2 rounded-[10px] border border-line-strong bg-bg pl-3 pr-1">
						<Search size={18} color={muted} />
						<TextInput
							value={query}
							onChangeText={setQuery}
							aria-label={t('search.label')}
							autoFocus
							autoCorrect={false}
							autoCapitalize="none"
							returnKeyType="search"
							className="flex-1 font-sans text-base text-fg"
							style={{ color: fg }}
							testID="fill-search-input"
						/>
						<IconButton
							icon={X}
							label={t('search.clear')}
							variant="text"
							onPress={() => setQuery(null)}
						/>
					</View>
				)}
				{list.length > 0 && (
					<ScrollView
						className="max-h-[320px] grow-0 rounded-2xl border border-line bg-card"
						keyboardShouldPersistTaps="handled"
					>
						{list.map((entry, i) => (
							<View key={entry.id}>
								{i > 0 && (
									<View className="ml-4 h-px bg-line" />
								)}
								<Pressable
									role="button"
									onPress={() => void pick(entry)}
									className="min-h-[62px] flex-row items-center gap-3 px-3.5 py-[9px]"
									testID={`fill-${entry.item.title}`}
								>
									<ItemTile entry={entry} />
									<View className="min-w-0 flex-1 gap-px">
										<Text
											numberOfLines={1}
											className="font-sans-semibold text-base"
										>
											{entry.item.title}
										</Text>
										{!!itemSubtitle(entry) && (
											<Text
												numberOfLines={1}
												variant="muted"
												className="text-[13px]"
											>
												{itemSubtitle(entry)}
											</Text>
										)}
									</View>
									{entry.id === recent && (
										<Badge variant="soft">
											{t('autofill.recent')}
										</Badge>
									)}
								</Pressable>
							</View>
						))}
					</ScrollView>
				)}
				<View className="flex-row gap-2.5">
					<Button
						size="lg"
						variant="secondary"
						leadingIcon={Search}
						className="flex-1"
						onPress={() => setQuery(query ?? '')}
						testID="fill-search"
					>
						{t('autofill.search')}
					</Button>
					<Button
						size="lg"
						variant="secondary"
						leadingIcon={Plus}
						className="flex-1"
						onPress={() => autofill?.newItem()}
						testID="fill-new"
					>
						{t('autofill.new')}
					</Button>
				</View>
				{coded && <CodeNote secret={fillOf(coded.item).totp} />}
				{failed && (
					<Alert status="danger" variant="simple">
						{t('unlock.error')}
					</Alert>
				)}
			</View>
		</KeyboardAvoidingView>
	);
}

/// The board's note under the buttons, with the current code.
function CodeNote({ secret }: { secret: string }) {
	const muted = useColor('text-muted');
	const { code } = useTotp(secret);
	if (!code) return null;
	return (
		<View className="flex-row items-center gap-2">
			<Timer size={16} color={muted} />
			<Text variant="muted" className="flex-1 text-[13px] leading-[19px]">
				{t('autofill.code', { code: formatCode(code) })}
			</Text>
		</View>
	);
}
