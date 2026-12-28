import { Button, IconButton, QrCode, Text } from '@wirecore/wirelayer-native';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { findExpiring, type Expiring } from '@wirevault/client/lib/health';
import { canShare } from '@wirevault/client/lib/shareRules';
import { pathOf } from '@wirevault/client/lib/tree';
import { useHealthStore } from '@wirevault/client/stores/health';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import type { FieldJs, SshCertificate } from '@wirevault/core-wasm';
import { str } from '@wirevault/ui/itemText';
import { router, useLocalSearchParams } from 'expo-router';
import * as Linking from 'expo-linking';
import {
	CalendarClock,
	ChevronLeft,
	ChevronRight,
	Download,
	Eye,
	EyeOff,
	ExternalLink,
	History,
	Lock,
	QrCode as QrIcon,
	Share as ShareIcon,
	ShieldAlert,
	Star,
} from 'lucide-react-native';
import { useEffect, useState, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText } from '../../../components/edit/FieldEditor';
import { CardGroup } from '../../../components/ui/CardGroup';
import { Note } from '../../../components/ui/Note';
import { useColor } from '../../../components/ui/useColor';
import { Collections } from '../../../components/vault/CollectionSheet';
import { CopyButton } from '../../../components/vault/CopyButton';
import { ItemTile } from '../../../components/vault/ItemTile';
import { t, useLocale, type Locale } from '../../../i18n';
import { shareAttachment } from '../../../lib/attachments';
import { compat } from '../../../lib/compat';
import { setFavorite } from '../../../lib/copy';
import { canEdit } from '../../../lib/editing';
import {
	canChangeMeta,
	formatDay,
	formatMonth,
	heroLine,
	linkedItem,
	linkedServers,
	masked,
	plainText,
	readOnlyNotice,
	shownSections,
	shownText,
	webLink,
	wifiPayload,
	type ReadOnlyNotice,
} from '../../../lib/itemView';
import { leakedItems } from '../../../lib/security';
import { useStore, useStoreVersion } from '../../../lib/storeBridge';
import { formatCode } from '../../../lib/totp';
import { typeText } from '../../../lib/typeText';
import { useTotp } from '../../../lib/useTotp';
import { selectLists } from '../../../lib/vaultData';

const selectResults = (h: ReturnType<typeof useHealthStore>) => h.results;
const selectReadOnly = (c: typeof compat) => c.readOnly;
const selectOrgs = (o: ReturnType<typeof useOrgsStore>) => o.orgs;

type SshValue = {
	privateKey: string | null;
	publicKey: string;
	fingerprint: string;
	keyType: string;
	certificate?: string;
};

/// M-Eintrag, M-Karte, M-SSH and M-Nur-lesen: an item of any type, read
/// only. Copies are sensitive and cleared after 30 seconds; hidden values
/// show on request; a TOTP code counts down.
export default function ItemScreen() {
	const locale = useLocale();
	const { id } = useLocalSearchParams<{ id: string }>();
	const { top, bottom } = useSafeAreaInsets();
	const items = useItemsStore();
	useStoreVersion(items, selectLists);
	const results = useStore(useHealthStore(), selectResults);
	const readOnly = useStore(compat, selectReadOnly);
	const orgs = useStore(useOrgsStore(), selectOrgs);
	const entry = items.items.get(id);

	// Gone (deleted elsewhere, a reload): back to the list.
	useEffect(() => {
		if (!entry || entry.deletedAt) router.back();
	}, [entry]);
	const expiring = useExpiring(entry);
	if (!entry || entry.deletedAt) return null;

	const { typeName, fieldLabel, sectionLabel } = typeText(
		entry.item.type,
		entry.vaultId,
		locale
	);
	const vault = items.vaults.find((v) => v.id === entry.vaultId);
	const org = orgs.find((o) => o.id === vault?.orgId);
	// Where it lies: its vault and folders.
	const place = vault && [
		vault.name,
		...pathOf(items.placeOf(entry.id) ?? '', vault.folders).map(
			(f) => f.name
		),
	];
	const meta = canChangeMeta(items, entry, readOnly);
	const favorite = !!items.metas.get(entry.id)?.favorite;
	const notice = readOnlyNotice(items, orgs, entry);
	const breaches = leakedItems(results).get(entry.id);
	const sections = shownSections(entry.item);
	const isNotes = (f: FieldJs) => f.type === 'multiline' && f.id === 'notes';
	const notes = sections.flatMap((s) => s.fields.filter(isNotes));
	const attachments = items.attachments.get(entry.id) ?? [];
	const servers = linkedServers(entry, items.items);
	const edited = entry.editedAt ?? entry.updatedAt;
	const field = (f: FieldJs) => (
		<FieldView
			key={f.id}
			field={f}
			label={fieldLabel(f)}
			entry={entry}
			locale={locale}
		/>
	);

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
					testID="item-back"
				/>
				<View className="flex-1" />
				{meta && (
					<IconButton
						icon={Star}
						label={t('item.favorite')}
						// A toggle: TalkBack reads "on"/"off" for a switch.
						role="switch"
						aria-checked={favorite}
						variant="text"
						size="lg"
						onPress={() =>
							void setFavorite(entry, !favorite).catch(() => {})
						}
						testID="item-favorite"
					/>
				)}
				<IconButton
					icon={History}
					label={t('item.history')}
					variant="text"
					size="lg"
					onPress={() => router.push(`/history/${entry.id}`)}
					testID="item-history"
				/>
				{canShare(items, entry, readOnly) && (
					<IconButton
						icon={ShareIcon}
						label={t('share.button')}
						variant="text"
						size="lg"
						onPress={() => router.push(`/share/${entry.id}`)}
						testID="item-share"
					/>
				)}
				{(readOnly || !!notice) && <ReadOnlyBadge />}
				{canEdit(items, entry, readOnly) && (
					<Button
						variant="text"
						onPress={() =>
							router.push({
								pathname: '/edit',
								params: { id: entry.id },
							})
						}
						testID="item-edit"
					>
						{t('item.edit')}
					</Button>
				)}
			</View>
			<ScrollView
				// The sheet for a new collection lies in here with its text field.
				keyboardShouldPersistTaps="handled"
				contentContainerClassName="gap-4 px-4 pt-1"
				contentContainerStyle={{ paddingBottom: bottom + 34 }}
				testID="item-view"
			>
				<View className="flex-row items-center gap-3.5 px-1">
					<ItemTile entry={entry} large />
					<View className="flex-1 gap-0.5">
						<Text
							role="heading"
							className="font-sans-bold text-2xl tracking-[-0.84px]"
							testID="item-title"
						>
							{entry.item.title}
						</Text>
						<Text variant="muted" className="text-[13px]">
							{heroLine(
								entry,
								typeName,
								place?.join(' › ') ?? null,
								org?.name ?? null
							)}
						</Text>
					</View>
				</View>
				{notice && <ReadOnlyNote notice={notice} locale={locale} />}
				{breaches !== undefined && (
					<Note
						icon={ShieldAlert}
						tone="danger"
						title={
							breaches === 1
								? t('item.breach')
								: t('item.breaches', {
										count: String(breaches),
									})
						}
						text={t('item.breachText', { title: entry.item.title })}
						testID="item-leaked"
					/>
				)}
				{expiring && (
					<ExpiryNote
						expiring={expiring}
						entry={entry}
						locale={locale}
					/>
				)}
				{sections.map((s) => (
					<CardGroup key={s.id} title={sectionLabel(s) || undefined}>
						{s.fields.filter((f) => !isNotes(f)).map(field)}
					</CardGroup>
				))}
				{entry.item.type === 'wifi' && <WifiQr entry={entry} />}
				{servers.length > 0 && (
					<CardGroup>
						{servers.map((s) => (
							<Row
								key={s.id}
								label={t('item.linkedServer')}
								value={
									<Value>
										{str(
											s.item.sections
												.flatMap((x) => x.fields)
												.find((f) => f.id === 'host')
										) || s.item.title}
									</Value>
								}
							>
								<OpenItem id={s.id} />
							</Row>
						))}
					</CardGroup>
				)}
				<CardGroup>
					{notes.map(field)}
					{attachments.map((a) => (
						<Attachment
							key={a.id}
							itemId={entry.id}
							id={a.id}
							name={a.name ?? t('item.unnamed')}
						/>
					))}
				</CardGroup>
				<Collections entry={entry} readOnly={readOnly} />
				{entry.item.type === 'sshKey' && (
					<Text
						variant="muted"
						className="px-1 text-[13px] leading-5"
					>
						{t('item.sshAgent')}
					</Text>
				)}
				<Text variant="muted" className="text-xs leading-[18px]">
					{t('item.modified', { date: formatDay(edited, locale) })}
				</Text>
			</ScrollView>
		</View>
	);
}

/// The expiry of a card, a `validUntil` date or an SSH certificate, as the
/// security report finds it.
function useExpiring(entry: DecryptedItem | undefined) {
	const [found, setFound] = useState<Expiring | null>(null);
	useEffect(() => {
		let live = true;
		setFound(null);
		if (entry)
			void findExpiring([entry], Date.now()).then(
				(list) => live && setFound(list[0] ?? null)
			);
		return () => {
			live = false;
		};
	}, [entry]);
	return found;
}

function ExpiryNote({
	expiring,
	entry,
	locale,
}: {
	expiring: Expiring;
	entry: DecryptedItem;
	locale: Locale;
}) {
	const f = entry.item.sections
		.flatMap((s) => s.fields)
		.find((x) => x.id === expiring.fieldId);
	// A month: the month itself ("Februar 2027"); else the first day it no
	// longer holds.
	const title =
		f?.type === 'monthYear'
			? t(expiring.expired ? 'item.expiredMonth' : 'item.expiresMonth', {
					month: formatMonth(str(f), locale),
				})
			: t(expiring.expired ? 'item.expiredOn' : 'item.expiresOn', {
					date: formatDay(
						new Date(expiring.at).toISOString(),
						locale
					),
				});
	return (
		<Note
			icon={CalendarClock}
			tone="warn"
			title={title}
			testID="item-expiring"
		/>
	);
}

function ReadOnlyBadge() {
	const color = useColor('text-fg');
	return (
		<View className="mr-2 h-[22px] flex-row items-center gap-1 rounded-full bg-line px-2">
			<Eye size={12} color={color} />
			<Text className="font-mono text-[11px]" testID="item-read-only">
				{t('item.readOnlyBadge')}
			</Text>
		</View>
	);
}

function ReadOnlyNote({
	notice,
	locale,
}: {
	notice: ReadOnlyNotice;
	locale: Locale;
}) {
	return (
		<Note
			icon={Lock}
			tone="warn"
			title={
				notice.until
					? t('item.readOnlyUntil', {
							date: formatDay(notice.until, locale),
						})
					: t('item.readOnly')
			}
			text={
				notice.org
					? t('item.readOnlyText', { org: notice.org })
					: t('item.readOnlyPrivate')
			}
			testID="item-read-only-note"
		/>
	);
}

/// A row of the boards: the label above the value, the buttons beside it.
function Row({
	label,
	value,
	children,
}: {
	label: string;
	value: ReactNode;
	children?: ReactNode;
}) {
	return (
		<View
			className="min-h-16 flex-row items-center gap-1 py-[9px] pl-4 pr-1.5"
			testID={`field-${label}`}
		>
			<View className="flex-1 gap-0.5">
				<Text variant="muted" className="text-[13px]">
					{label}
				</Text>
				{value}
			</View>
			{children}
		</View>
	);
}

function Value({
	children,
	mono,
	lines,
}: {
	children: ReactNode;
	mono?: boolean;
	lines?: number;
}) {
	return (
		<Text
			numberOfLines={lines}
			ellipsizeMode={lines ? 'middle' : undefined}
			className={mono ? 'font-mono text-sm' : 'text-base'}
		>
			{children}
		</Text>
	);
}

/// "Anhang laden": streamed, opened in the core, handed to the share sheet.
function Attachment({
	itemId,
	id,
	name,
}: {
	itemId: string;
	id: string;
	name: string;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	async function load() {
		setBusy(true);
		setError('');
		try {
			await shareAttachment(itemId, id);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<Row
			label={t('item.attachment')}
			value={
				<>
					<Value>{name}</Value>
					{!!error && (
						<Text
							className="text-[13px] text-danger"
							testID="attachment-error"
						>
							{error}
						</Text>
					)}
				</>
			}
		>
			<IconButton
				icon={Download}
				label={t('item.loadAttachment')}
				variant="text"
				size="lg"
				loading={busy}
				aria-busy={busy}
				onPress={() => void load()}
				testID={`attachment-${name}`}
			/>
		</Row>
	);
}

function OpenItem({ id }: { id: string }) {
	return (
		<IconButton
			icon={ChevronRight}
			label={t('item.openItem')}
			variant="text"
			size="lg"
			onPress={() => router.push(`/item/${id}`)}
		/>
	);
}

/// One field by its type: hidden values with "anzeigen", TOTP with its
/// countdown, websites with "öffnen", the rest with "kopieren".
function FieldView({
	field: f,
	label,
	entry,
	locale,
}: {
	field: FieldJs;
	label: string;
	entry: DecryptedItem;
	locale: Locale;
}) {
	const items = useItemsStore();
	const copy = (value: () => string, what = label) => (
		<CopyButton
			value={value}
			entry={entry}
			label={t('item.copy', { label: what })}
			testID={`copy-${f.id}`}
		/>
	);
	switch (f.type) {
		case 'concealed':
			return (
				<Concealed field={f} label={label} type={entry.item.type}>
					{copy(() => str(f))}
				</Concealed>
			);
		case 'totp':
			return <Totp field={f} label={label} copy={copy} />;
		case 'sshKey':
			return (
				<SshKey
					value={f.value as SshValue}
					copy={copy}
					locale={locale}
				/>
			);
		case 'multiline':
			return (
				<Row
					label={label}
					value={
						<Text className="text-[15px] leading-[22px]">
							{str(f)}
						</Text>
					}
				>
					{f.id !== 'notes' && copy(() => str(f))}
				</Row>
			);
		case 'boolean':
			return (
				<Row
					label={label}
					value={<Value>{t(f.value ? 'item.yes' : 'item.no')}</Value>}
				/>
			);
		case 'passkey': {
			const p = f.value as { rpId: string; userName: string };
			return (
				<Row
					label={t('item.passkey')}
					value={<Value>{[p.rpId, p.userName].join(', ')}</Value>}
				/>
			);
		}
	}
	const text = plainText(f, locale);
	if (text === null)
		return (
			<Row label={label} value={<Value>{t('item.unsupported')}</Value>} />
		);
	const link = webLink(f);
	const target = linkedItem(f, items.items);
	return (
		<Row label={label} value={<Value>{shownText(f, locale)}</Value>}>
			{link ? (
				<IconButton
					icon={ExternalLink}
					label={t('item.openSite')}
					variant="text"
					size="lg"
					onPress={() => void Linking.openURL(link)}
					testID={`open-${f.id}`}
				/>
			) : target ? (
				<OpenItem id={target.id} />
			) : (
				copy(() => text)
			)}
		</Row>
	);
}

function Concealed({
	field,
	label,
	type,
	children,
}: {
	field: FieldJs;
	label: string;
	type: string;
	children?: ReactNode;
}) {
	const [shown, setShown] = useState(false);
	return (
		<Row
			label={label}
			value={
				shown ? (
					<Text
						className="font-mono text-base"
						testID={`value-${field.id}`}
					>
						{str(field)}
					</Text>
				) : (
					<Text
						aria-label={t('item.hidden', { label })}
						className="font-mono text-[15px] tracking-[1.5px]"
						testID={`value-${field.id}`}
					>
						{masked(field, type)}
					</Text>
				)
			}
		>
			<IconButton
				icon={shown ? EyeOff : Eye}
				label={t(shown ? 'item.hide' : 'item.show', { label })}
				variant="text"
				size="lg"
				onPress={() => setShown(!shown)}
				testID={`reveal-${field.id}`}
			/>
			{children}
		</Row>
	);
}

function Totp({
	field,
	label,
	copy,
}: {
	field: FieldJs;
	label: string;
	copy: (value: () => string) => ReactNode;
}) {
	const totp = useTotp(str(field));
	if (totp.invalid)
		return (
			<Row label={label} value={<Value>{t('item.totpInvalid')}</Value>} />
		);
	return (
		<Row
			label={label}
			value={
				<View className="flex-row items-center gap-2.5">
					<Text className="font-mono text-[22px]" testID="totp-code">
						{formatCode(totp.code)}
					</Text>
					<Text variant="muted" className="text-[13px]">
						{t('item.totpLeft', {
							seconds: String(totp.remaining),
						})}
					</Text>
				</View>
			}
		>
			{!!totp.code && copy(() => totp.code)}
		</Row>
	);
}

function SshKey({
	value,
	copy,
	locale,
}: {
	value: SshValue;
	copy: (value: () => string, what: string) => ReactNode;
	locale: Locale;
}) {
	const [shown, setShown] = useState(false);
	const cert = useCertificate(value);
	const date = (s: number | null) =>
		s === null ? '' : formatDay(new Date(s * 1000).toISOString(), locale);
	const certText = !value.certificate
		? ''
		: cert === 'unreadable'
			? t('item.certUnreadable')
			: !cert
				? ''
				: cert.status === 'valid'
					? cert.validBefore === null
						? t('item.certForever')
						: t('item.certValidUntil', {
								date: date(cert.validBefore),
							})
					: cert.status === 'expired'
						? t('item.certExpired', {
								date: date(cert.validBefore),
							})
						: cert.status === 'notYetValid'
							? t('item.certNotYetValid', {
									date: date(cert.validAfter),
								})
							: cert.status === 'otherKey'
								? t('item.certOtherKey')
								: t('item.certHost');
	return (
		<>
			<Row
				label={t('item.sshType')}
				value={<Value>{value.keyType}</Value>}
			/>
			<Row
				label={t('item.sshFingerprint')}
				value={<Value mono>{value.fingerprint}</Value>}
			>
				{copy(() => value.fingerprint, t('item.sshFingerprint'))}
			</Row>
			<Row
				label={t('item.sshPublic')}
				value={
					<Value mono lines={1}>
						{value.publicKey}
					</Value>
				}
			>
				{copy(() => value.publicKey, t('item.sshPublic'))}
			</Row>
			{!!value.certificate && (
				<Row
					label={t('item.sshCertificate')}
					value={<Value>{certText}</Value>}
				>
					{copy(
						() => value.certificate ?? '',
						t('item.sshCertificate')
					)}
				</Row>
			)}
			{!!value.privateKey && (
				<Row
					label={t('item.sshPrivate')}
					value={
						shown ? (
							<Text className="font-mono text-xs">
								{value.privateKey}
							</Text>
						) : (
							<Text
								aria-label={t('item.hidden', {
									label: t('item.sshPrivate'),
								})}
								className="font-mono text-[15px] tracking-[1.5px]"
							>
								••••••••••••
							</Text>
						)
					}
				>
					<IconButton
						icon={shown ? EyeOff : Eye}
						label={t(shown ? 'item.hide' : 'item.show', {
							label: t('item.sshPrivate'),
						})}
						variant="text"
						size="lg"
						onPress={() => setShown(!shown)}
						testID="reveal-private-key"
					/>
				</Row>
			)}
		</>
	);
}

/// The certificate's validity as the SSH agents judge it (the core).
function useCertificate(value: SshValue) {
	const [cert, setCert] = useState<SshCertificate | 'unreadable' | null>(
		null
	);
	useEffect(() => {
		let live = true;
		setCert(null);
		if (value.certificate)
			cryptoApi
				.sshCertificate(
					value.certificate,
					value.publicKey,
					Math.floor(Date.now() / 1000)
				)
				.then(
					(c) => live && setCert(c),
					() => live && setCert('unreadable')
				);
		return () => {
			live = false;
		};
	}, [value.certificate, value.publicKey]);
	return cert;
}

/// The network as a QR code: it holds the password, so only on request.
function WifiQr({ entry }: { entry: DecryptedItem }) {
	const [shown, setShown] = useState(false);
	const field = (id: string) =>
		str(
			entry.item.sections
				.flatMap((s) => s.fields)
				.find((f) => f.id === id)
		);
	if (!field('ssid')) return null;
	const payload = wifiPayload(
		field('ssid'),
		field('password'),
		field('security')
	);
	return (
		<CardGroup>
			<Row label={t('item.wifiQr')} value={null}>
				<IconButton
					icon={QrIcon}
					label={t('item.showQr')}
					role="switch"
					aria-checked={shown}
					variant="text"
					size="lg"
					onPress={() => setShown(!shown)}
					testID="wifi-qr"
				/>
			</Row>
			{shown && (
				<View className="items-center p-4">
					<QrCode
						value={payload}
						label={t('item.wifiQr')}
						size={200}
					/>
				</View>
			)}
		</CardGroup>
	);
}
