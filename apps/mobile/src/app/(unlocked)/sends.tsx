import {
	Button,
	IconButton,
	SegmentedControl,
	Text,
} from '@wirecore/wirelayer-native';
import type { SendRequestDto } from '@wirevault/client/lib/sendApi';
import { useSendsStore, type Intake } from '@wirevault/client/stores/sends';
import { router, useFocusEffect } from 'expo-router';
import { File, FileText, Inbox, Plus } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SubmissionsSheet } from '../../components/SubmissionsSheet';
import { CardGroup } from '../../components/ui/CardGroup';
import { Note } from '../../components/ui/Note';
import { PersonRow } from '../../components/ui/Rows';
import { ScreenHeader } from '../../components/ui/ScreenHeader';
import { t, useLocale } from '../../i18n';
import { errorMessage } from '../../lib/errors';
import { activeSends, requestLine, sendLine, viewsText } from '../../lib/sends';
import { useStoreVersion } from '../../lib/storeBridge';
import { openWebApp } from '../../lib/webApp';

type Sends = ReturnType<typeof useSendsStore>;
const selectLists = (s: Sends) => [s.sends, s.requests, s.owned];

/// M-Sends: the own Sends that can still be opened and the requests, each
/// with what it was given; a request with waiting submissions shows them
/// with "Ansehen" (`SubmissionsSheet`), where each is taken into its vault
/// as a note (the client's intake) or discarded. "+" makes a new Send (M-Send); a new request, deleting and
/// the rest happen in the web app.
export default function SendsScreen() {
	const locale = useLocale();
	const { bottom } = useSafeAreaInsets();
	const store = useSendsStore();
	useStoreVersion(store, selectLists);
	const [tab, setTab] = useState<'sends' | 'requests'>('sends');
	const [viewed, setViewed] = useState<SendRequestDto | null>(null);
	const [message, setMessage] = useState('');
	const [error, setError] = useState('');

	useFocusEffect(
		useCallback(() => {
			setError('');
			void store.load().catch((e: unknown) => setError(errorMessage(e)));
		}, [store])
	);

	// What the sheet took in. Failed ones stay and are told.
	function taken({ taken: count, failed }: Intake) {
		setError('');
		setMessage(
			failed.length
				? t('sends.intakeMixed', {
						taken: String(count),
						failed: String(failed.length),
					})
				: t('sends.intaken', { count: String(count) })
		);
	}

	const sends = activeSends(store.sends, Date.now());
	const waiting = store.requests.filter((r) => r.pending > 0);
	const label = (r: SendRequestDto) =>
		store.owned.get(r.id)?.label || t('sends.request');

	return (
		<View className="flex-1 bg-bg">
			<ScreenHeader
				title={t('sends.title')}
				action={
					<IconButton
						icon={Plus}
						label={t('sends.new')}
						variant="text"
						size="lg"
						onPress={() => router.push('/send')}
						testID="sends-new"
					/>
				}
			/>
			<ScrollView
				contentContainerClassName="gap-4 px-4 pt-2"
				contentContainerStyle={{ paddingBottom: bottom + 20 }}
			>
				<SegmentedControl
					label={t('sends.title')}
					block
					items={[
						{ value: 'sends', label: t('sends.tabSends') },
						{ value: 'requests', label: t('sends.tabRequests') },
					]}
					value={tab}
					onValueChange={setTab}
					testID="sends-tabs"
				/>
				{!!error && (
					<Text className="text-danger" testID="sends-error">
						{error}
					</Text>
				)}
				{!!message && (
					<Text variant="muted" testID="sends-message">
						{message}
					</Text>
				)}
				{tab === 'sends' ? (
					sends.length ? (
						<CardGroup
							title={t('sends.active')}
							testID="sends-list"
						>
							{sends.map((s) => (
								<PersonRow
									key={s.id}
									icon={s.kind === 'file' ? File : FileText}
									title={
										store.owned.get(s.id)?.title ||
										t(
											s.kind === 'file'
												? 'sends.kindFile'
												: 'sends.kindText'
										)
									}
									subtitle={sendLine(s, locale)}
									badge={{
										text: viewsText(s),
										variant: 'soft',
									}}
									testID={`send-${s.id}`}
								/>
							))}
						</CardGroup>
					) : (
						<Text variant="muted" className="px-1">
							{t('sends.none')}
						</Text>
					)
				) : (
					<>
						<Text
							variant="muted"
							className="px-1 text-[13px] leading-5"
						>
							{t('sends.requestsHint')}
						</Text>
						{store.requests.length ? (
							<CardGroup>
								{store.requests.map((r) => (
									<PersonRow
										key={r.id}
										icon={Inbox}
										title={label(r)}
										subtitle={requestLine(r, locale)}
										testID={`request-${r.id}`}
									/>
								))}
							</CardGroup>
						) : (
							<Text variant="muted" className="px-1">
								{t('sends.noRequests')}
							</Text>
						)}
						<Button
							variant="outline"
							block
							onPress={() => openWebApp('/sends')}
							testID="sends-new-request"
						>
							{t('sends.newRequest')}
						</Button>
					</>
				)}
				{waiting.map((r) => (
					<Note
						key={r.id}
						icon={Inbox}
						tone="info"
						title={
							r.pending === 1
								? t('sends.submissionOne')
								: t('sends.submissions', {
										count: String(r.pending),
									})
						}
						text={label(r)}
						action={
							<Button
								variant="soft"
								onPress={() => {
									setMessage('');
									setViewed(r);
								}}
								testID={`view-${r.id}`}
							>
								{t('sends.view')}
							</Button>
						}
						testID={`submissions-${r.id}`}
					/>
				))}
			</ScrollView>
			{viewed && (
				<SubmissionsSheet
					key={viewed.id}
					request={viewed}
					title={label(viewed)}
					onTaken={taken}
					onClose={() => setViewed(null)}
				/>
			)}
		</View>
	);
}
