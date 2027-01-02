import { Button, Drawer, IconButton, Text } from '@wirecore/wirelayer-native';
import type { SendRequestDto } from '@wirevault/client/lib/sendApi';
import {
	useSendsStore,
	type Intake,
	type Waiting,
} from '@wirevault/client/stores/sends';
import { Copy, Share2 } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { t, useLocale } from '../i18n';
import { shareFile } from '../lib/attachments';
import { copySecret } from '../lib/copy';
import { errorMessage } from '../lib/errors';

/// The waiting submissions of a request, opened for a look: a text is shown,
/// a file goes to the share sheet. Each is taken in as a note or discarded;
/// discarding asks in place, as a second dialog cannot open over the sheet.
export function SubmissionsSheet({
	request,
	title,
	onTaken,
	onClose,
}: {
	request: SendRequestDto;
	title: string;
	onTaken: (result: Intake) => void;
	onClose: () => void;
}) {
	const locale = useLocale();
	const store = useSendsStore();
	const [waiting, setWaiting] = useState<Waiting[] | null>(null);
	const [asked, setAsked] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');

	useEffect(() => {
		let open = true;
		store.openSubmissions(request).then(
			(list) => open && setWaiting(list),
			(e: unknown) => {
				if (!open) return;
				setWaiting([]);
				setError(errorMessage(e));
			}
		);
		return () => {
			open = false;
		};
	}, [store, request]);

	async function run(action: () => Promise<void>) {
		setBusy(true);
		setError('');
		try {
			await action();
		} catch (e) {
			setError(errorMessage(e));
		} finally {
			setBusy(false);
		}
	}

	/// Leaves those in `keep`; the sheet closes after the last.
	function settle(keep: (id: string) => boolean) {
		const left = (waiting ?? []).filter((w) => keep(w.submission.id));
		setWaiting(left);
		if (!left.length) onClose();
	}

	const take = (id?: string) =>
		run(async () => {
			const result = await store.intake(request, id);
			onTaken(result);
			const failed = result.failed.map((f) => f.id);
			settle((w) => failed.includes(w) || (!!id && w !== id));
			if (result.failed.length) throw result.failed[0].error;
		});

	const discard = (id: string) =>
		run(async () => {
			await store.discardSubmission(request.id, id);
			setAsked(null);
			settle((w) => w !== id);
		});

	const share = (w: Waiting) =>
		run(async () => {
			const file = await store.submissionFile(request, w.submission);
			if (file) await shareFile(file.name, file.data);
		});

	return (
		<Drawer open onOpenChange={(open) => !open && onClose()} title={title}>
			<View className="gap-4" testID="submissions-sheet">
				{!!error && (
					<Text className="text-danger" testID="submissions-error">
						{error}
					</Text>
				)}
				{!waiting && <Text variant="muted">{t('sends.opening')}</Text>}
				{waiting?.length === 0 && !error && (
					<Text variant="muted">{t('sends.noneWaiting')}</Text>
				)}
				{waiting?.map((w) => {
					const { id, createdAt } = w.submission;
					return (
						<View
							key={id}
							className="gap-3 rounded-xl border border-line p-3.5"
							testID={`submission-${id}`}
						>
							<Text variant="muted" className="text-[13px]">
								{new Date(createdAt).toLocaleString(locale)}
							</Text>
							{w.error ? (
								<Text>{errorMessage(w.error)}</Text>
							) : w.text !== undefined ? (
								<View className="flex-row items-start gap-2">
									<Text
										selectable
										className="flex-1 font-mono text-sm leading-[21px]"
										testID="submission-text"
									>
										{w.text}
									</Text>
									<IconButton
										icon={Copy}
										label={t('send.copy')}
										variant="text"
										size="lg"
										onPress={() => copySecret(w.text!)}
										testID="submission-copy"
									/>
								</View>
							) : (
								<>
									<Text className="font-sans-semibold text-sm">
										{w.fileName}
									</Text>
									<Button
										variant="outline"
										block
										leadingIcon={Share2}
										disabled={busy}
										onPress={() => void share(w)}
										testID="submission-share"
									>
										{t('sends.openFile')}
									</Button>
								</>
							)}
							{asked === id ? (
								<>
									<Text className="font-sans-semibold text-sm">
										{t('sends.discardTitle')}
									</Text>
									<Text variant="muted" className="text-sm">
										{t('sends.discardText')}
									</Text>
									<Button
										variant="outline"
										block
										disabled={busy}
										onPress={() => setAsked(null)}
									>
										{t('edit.cancel')}
									</Button>
									<Button
										variant="soft"
										color="danger"
										block
										loading={busy}
										onPress={() => void discard(id)}
										testID="submission-discard-confirm"
									>
										{t('edit.discard')}
									</Button>
								</>
							) : (
								<>
									{!w.error && (
										<Button
											block
											disabled={busy}
											onPress={() => void take(id)}
											testID="submission-take"
										>
											{t('sends.take')}
										</Button>
									)}
									<Button
										variant="text"
										block
										disabled={busy}
										onPress={() => setAsked(id)}
										testID="submission-discard"
									>
										{t('edit.discard')}
									</Button>
								</>
							)}
						</View>
					);
				})}
				{(waiting?.length ?? 0) > 1 && (
					<Button
						size="lg"
						block
						variant="outline"
						disabled={busy}
						onPress={() => void take()}
						testID="submissions-take-all"
					>
						{t('sends.takeAll')}
					</Button>
				)}
			</View>
		</Drawer>
	);
}
