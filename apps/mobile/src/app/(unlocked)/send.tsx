import {
	Button,
	Drawer,
	IconButton,
	SegmentedControl,
	Text,
} from '@wirecore/wirelayer-native';
import { MAX_DAYS, MAX_TITLE_CHARS } from '@wirevault/client/lib/sendApi';
import { useSendsStore } from '@wirevault/client/stores/sends';
import { formatBytes } from '@wirevault/ui/attachments';
import * as DocumentPicker from 'expo-document-picker';
import { File as FsFile } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import { Copy, Link2, Paperclip, Share2 } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, Share, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Choice } from '../../components/edit/FieldEditor';
import { ChoiceBox, TextBox } from '../../components/edit/TextBox';
import { ScreenHeader } from '../../components/ui/ScreenHeader';
import { t, useLocale } from '../../i18n';
import { copySecret } from '../../lib/copy';
import { errorMessage } from '../../lib/errors';
import { withoutLeaveLock } from '../../lib/locking';
import { DAY_CHOICES, dayText, linkSummary, parseViews } from '../../lib/sends';

type Mode = 'text' | 'file' | 'photo';
type Made = { link: string; summary: string };
/// A picked file or photo: the pickers' copy in the app's cache, with the
/// name and type the system gave (the copy's own name is made up).
type Picked = { file: FsFile; name: string; type: string };

/// M-Send and M-Send-Link: a text, a file or a photo, how long and how
/// often it can be opened, an optional password; "Link erstellen und
/// teilen" seals and uploads it (the client's `createSend`) and shows the
/// link once in a sheet, to copy (cleared after 30 seconds) or to share.
/// The link lives in this screen only: it is gone once the sheet closes.
export default function NewSend() {
	const locale = useLocale();
	const { bottom } = useSafeAreaInsets();
	const params = useLocalSearchParams<{ title?: string }>();
	const [mode, setMode] = useState<Mode>('text');
	const [title, setTitle] = useState(params.title ?? '');
	const [text, setText] = useState('');
	const [file, setFile] = useState<Picked | null>(null);
	const [days, setDays] = useState(7);
	const [views, setViews] = useState('');
	const [password, setPassword] = useState('');
	const [sheet, setSheet] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [made, setMade] = useState<Made | null>(null);
	// The pickers copy into the app's cache; the copies go with the screen.
	const copies = useRef<FsFile[]>([]);
	useEffect(
		() => () =>
			copies.current.forEach((c) => {
				try {
					c.delete();
				} catch {
					// Gone already.
				}
			}),
		[]
	);

	async function pick() {
		setError('');
		// The picker covers the app: no leaving (lib/locking).
		const asset = await withoutLeaveLock(async () =>
			mode === 'file'
				? (
						await DocumentPicker.getDocumentAsync({
							copyToCacheDirectory: true,
						})
					).assets?.[0]
				: (
						await ImagePicker.launchImageLibraryAsync({
							mediaTypes: ['images'],
						})
					).assets?.[0]
		);
		if (!asset) return;
		const copy = new FsFile(asset.uri);
		copies.current.push(copy);
		const name =
			('name' in asset ? asset.name : asset.fileName) || copy.name;
		setFile({
			file: copy,
			name,
			type: asset.mimeType || 'application/octet-stream',
		});
		// The list of Sends shows the title: the file's name unless one was typed.
		const auto = name.slice(0, MAX_TITLE_CHARS);
		setTitle((now) =>
			!now || now === file?.name.slice(0, MAX_TITLE_CHARS) ? auto : now
		);
	}

	async function create() {
		const maxViews = parseViews(views);
		const picked = file;
		const content = mode === 'text' ? text : picked;
		if (title.trim().length > MAX_TITLE_CHARS) {
			setError(t('send.tooLong', { max: String(MAX_TITLE_CHARS) }));
			return;
		}
		if (maxViews === null || !content || days > MAX_DAYS) {
			setError(t('send.invalid'));
			return;
		}
		setError('');
		setBusy(true);
		const expiresAt = new Date(Date.now() + days * 86_400_000);
		try {
			const link = await useSendsStore().createSend({
				title: title.trim(),
				// What createSend reads of a File: name, type, size, stream().
				...(mode === 'text'
					? { text }
					: {
							file: {
								name: picked?.name,
								type: picked?.type,
								size: picked?.file.size,
								stream: () => picked?.file.stream(),
							} as unknown as globalThis.File,
						}),
				expiresAt,
				maxViews: maxViews || undefined,
				password: password || undefined,
				hideSender: false,
			});
			setMade({
				link,
				summary: linkSummary(
					{ expiresAt, maxViews, password: !!password },
					locale
				),
			});
		} catch (e) {
			const limit = (e as { limit?: number } | null)?.limit;
			setError(
				(e as Error)?.message === 'SEND_TOO_LARGE' &&
					limit !== undefined
					? t('send.tooLarge', { max: formatBytes(limit, locale) })
					: errorMessage(e)
			);
		} finally {
			setBusy(false);
			setPassword('');
		}
	}

	const done = () => {
		setMade(null);
		router.back();
	};

	return (
		<View className="flex-1 bg-bg">
			<ScreenHeader title={t('send.title')} />
			<ScrollView
				contentContainerClassName="gap-4 px-4 pt-2"
				contentContainerStyle={{ paddingBottom: bottom + 20 }}
				keyboardShouldPersistTaps="handled"
			>
				<SegmentedControl
					label={t('send.title')}
					block
					items={[
						{ value: 'text', label: t('send.text') },
						{ value: 'file', label: t('send.file') },
						{ value: 'photo', label: t('send.photo') },
					]}
					value={mode}
					onValueChange={(next) => {
						setMode(next);
						setFile(null);
					}}
					testID="send-mode"
				/>
				<TextBox
					label={t('send.name')}
					value={title}
					onChangeText={setTitle}
					maxLength={MAX_TITLE_CHARS}
					testID="send-title"
				/>
				{mode === 'text' ? (
					<TextBox
						label={t('send.content')}
						value={text}
						onChangeText={setText}
						multiline
						mono
						autoCapitalize="none"
						autoCorrect={false}
						testID="send-text"
					/>
				) : (
					<View className="gap-1.5">
						{file && (
							<Text testID="send-file">
								{file.name}
								{file.file.size
									? ` · ${formatBytes(file.file.size, locale)}`
									: ''}
							</Text>
						)}
						<Button
							variant="outline"
							leadingIcon={Paperclip}
							onPress={() =>
								void pick().catch((e: unknown) =>
									setError(errorMessage(e))
								)
							}
							testID="send-pick"
						>
							{mode === 'file'
								? t('send.pickFile')
								: t('send.pickPhoto')}
						</Button>
					</View>
				)}
				<View className="flex-row gap-3">
					<ChoiceBox
						label={t('send.available')}
						value={dayText(days)}
						onPress={() => setSheet(true)}
						testID="send-days"
					/>
					<View className="flex-1">
						<TextBox
							label={t('send.maxViews')}
							value={views}
							onChangeText={setViews}
							keyboardType="number-pad"
							testID="send-views"
						/>
					</View>
				</View>
				<View className="gap-1.5">
					<TextBox
						label={t('send.password')}
						value={password}
						onChangeText={setPassword}
						secureTextEntry
						autoCapitalize="none"
						autoCorrect={false}
						testID="send-password"
					/>
					<Text variant="muted" className="text-xs leading-[17px]">
						{t('send.passwordHint')}
					</Text>
				</View>
				{!!error && (
					<Text className="text-danger" testID="send-error">
						{error}
					</Text>
				)}
				<Button
					size="lg"
					block
					leadingIcon={Link2}
					loading={busy}
					onPress={() => void create()}
					testID="send-create"
				>
					{t('send.create')}
				</Button>
				<Text variant="muted" className="text-[13px] leading-5">
					{t('send.once')}
				</Text>
			</ScrollView>
			<Drawer
				open={sheet}
				onOpenChange={setSheet}
				title={t('send.available')}
			>
				<View>
					{DAY_CHOICES.map((d) => (
						<Choice
							key={d}
							label={dayText(d)}
							chosen={d === days}
							onPress={() => {
								setDays(d);
								setSheet(false);
							}}
							testID={`send-days-${d}`}
						/>
					))}
				</View>
			</Drawer>
			<Drawer
				open={!!made}
				onOpenChange={(open) => !open && done()}
				title={t('send.sheet')}
				hideTitle
				closable={false}
			>
				{made && (
					<View className="gap-4" testID="send-link-sheet">
						<Text
							role="heading"
							className="font-sans-bold text-xl leading-[25px] tracking-[-0.6px]"
						>
							{t('send.ready')}
						</Text>
						<Text
							variant="muted"
							className="text-sm leading-[21px]"
						>
							{t('send.readyText')}
						</Text>
						<View className="flex-row items-center gap-2 rounded-xl border border-line bg-bg-2 py-2.5 pl-3.5 pr-1.5">
							<Text
								className="flex-1 font-mono text-[13px] leading-[21px]"
								testID="send-link"
							>
								{made.link}
							</Text>
							<IconButton
								icon={Copy}
								label={t('send.copy')}
								variant="text"
								size="lg"
								onPress={() => copySecret(made.link)}
								testID="send-copy"
							/>
						</View>
						<Text variant="muted" className="text-[13px] leading-5">
							{made.summary}
						</Text>
						<Button
							size="lg"
							block
							leadingIcon={Share2}
							onPress={() =>
								void Share.share({ message: made.link }).catch(
									() => {}
								)
							}
							testID="send-share"
						>
							{t('send.share')}
						</Button>
						<Button
							size="lg"
							block
							variant="text"
							onPress={done}
							testID="send-done"
						>
							{t('send.done')}
						</Button>
					</View>
				)}
			</Drawer>
		</View>
	);
}
