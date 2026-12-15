<script setup lang="ts">
	import { computed, onBeforeUnmount, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		Progress,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import { errorCode } from '@wirevault/client/lib/errors';
	import {
		useItemsStore,
		type Attachment,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { formatBytes, previewKind } from '@wirevault/ui/attachments';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { saveFile } from '../../lib/transfer';

	// The attachments of a saved item: list, download, preview (images and
	// plain text, in memory only), and with `writable` upload (click or
	// drop) and delete. `source`: another store's list and download (another
	// account's item through emergency access, read only).
	const props = defineProps<{
		entry: DecryptedItem;
		writable: boolean;
		source?: {
			list: Attachment[];
			download: (
				attachmentId: string,
				progress: (share: number) => void
			) => Promise<{ name: string; mime: string; data: Blob }>;
		};
	}>();
	const { t, locale } = useI18n();
	const items = useItemsStore();
	const errorText = useErrorText();

	const list = computed(
		() => props.source?.list ?? items.attachments.get(props.entry.id) ?? []
	);
	const error = ref('');
	// The transfer in progress: its text and share (undefined: unknown).
	const busy = ref<{ text: string; share?: number } | null>(null);
	const dragging = ref(false);
	const input = ref<HTMLInputElement | null>(null);
	const preview = ref<{
		name: string;
		url?: string;
		text?: string;
	} | null>(null);

	const size = (bytes: number) => formatBytes(bytes, locale.value);

	function fail(e: unknown) {
		const limit = (e as { limit?: number } | null)?.limit;
		error.value =
			errorCode(e) === undefined &&
			(e as Error)?.message === 'ATTACHMENT_TOO_LARGE' &&
			limit !== undefined
				? t('attachments.tooLarge', { max: size(limit) })
				: errorText(e);
	}

	async function run(action: () => Promise<unknown>) {
		if (busy.value) return;
		error.value = '';
		try {
			await action();
		} catch (e) {
			fail(e);
		} finally {
			busy.value = null;
		}
	}

	// One file after the other: each is sealed in the worker, then sent.
	const upload = (files: FileList | File[] | null | undefined) =>
		run(async () => {
			for (const file of Array.from(files ?? [])) {
				busy.value = {
					text: t('attachments.sealing', { name: file.name }),
				};
				await items.uploadAttachment(
					props.entry.id,
					file,
					file.name,
					(phase, share) =>
						(busy.value = {
							text: t(`attachments.${phase}`, {
								name: file.name,
							}),
							share,
						})
				);
			}
		});

	function picked() {
		const files = input.value?.files;
		void upload(files ? Array.from(files) : []).finally(() => {
			if (input.value) input.value.value = '';
		});
	}

	function dropped(event: DragEvent) {
		dragging.value = false;
		if (props.writable) void upload(event.dataTransfer?.files);
	}

	const fetchFile = (a: Attachment) => {
		const progress = (share: number) => {
			busy.value = {
				text: t('attachments.loading', { name: a.name ?? '' }),
				share,
			};
		};
		return props.source
			? props.source.download(a.id, progress)
			: items.downloadAttachment(props.entry.id, a.id, progress);
	};

	const download = (a: Attachment) =>
		run(async () => {
			const file = await fetchFile(a);
			saveFile(file.name, file.data);
		});

	const show = (a: Attachment) =>
		run(async () => {
			const kind = previewKind(a.mime, a.size);
			const file = await fetchFile(a);
			// Gone meanwhile: no object URL that nobody would revoke.
			if (unmounted) return;
			closePreview();
			preview.value =
				kind === 'image'
					? {
							name: file.name,
							// The type as checked, whatever the file says.
							url: URL.createObjectURL(
								new Blob([file.data], { type: a.mime })
							),
						}
					: { name: file.name, text: await file.data.text() };
		});

	function closePreview() {
		if (preview.value?.url) URL.revokeObjectURL(preview.value.url);
		preview.value = null;
	}
	let unmounted = false;
	onBeforeUnmount(() => {
		unmounted = true;
		closePreview();
	});

	async function remove(a: Attachment) {
		const sure = await confirm({
			title: t('attachments.deleteTitle'),
			description: t('attachments.deleteBody', {
				name: a.name ?? t('attachments.unreadable'),
			}),
			confirmLabel: t('attachments.delete'),
			cancelLabel: t('attachments.cancel'),
			status: 'danger',
		});
		if (sure) await run(() => items.deleteAttachment(props.entry.id, a.id));
	}
</script>

<template>
	<section
		data-testid="attachments"
		class="flex flex-col gap-2 rounded p-2"
		:class="{ 'outline-2 outline-dashed': dragging }"
		@dragover.prevent="dragging = writable"
		@dragleave="dragging = false"
		@drop.prevent="dropped"
	>
		<h3 class="font-semibold">{{ t('attachments.title') }}</h3>
		<Alert v-if="error" status="danger" data-testid="attachment-error">{{
			error
		}}</Alert>
		<p v-if="!list.length && !writable">{{ t('attachments.none') }}</p>
		<ul class="flex flex-col gap-1">
			<li
				v-for="a in list"
				:key="a.id"
				data-testid="attachment"
				class="flex flex-wrap items-center gap-2"
			>
				<span class="font-medium" data-testid="attachment-name">{{
					a.name ?? t('attachments.unreadable')
				}}</span>
				<span v-if="a.size !== null" class="text-sm">{{
					size(a.size)
				}}</span>
				<template v-if="a.name !== null">
					<Button
						variant="secondary"
						data-testid="attachment-download"
						:disabled="!!busy"
						@click="download(a)"
						>{{ t('attachments.download') }}</Button
					>
					<Button
						v-if="previewKind(a.mime, a.size)"
						variant="secondary"
						data-testid="attachment-preview"
						:disabled="!!busy"
						@click="show(a)"
						>{{ t('attachments.preview') }}</Button
					>
				</template>
				<Button
					v-if="writable"
					variant="secondary"
					data-testid="attachment-delete"
					:disabled="!!busy"
					@click="remove(a)"
					>{{ t('attachments.delete') }}</Button
				>
			</li>
		</ul>
		<Progress
			v-if="busy"
			data-testid="attachment-progress"
			:label="busy.text"
			:value="Math.round((busy.share ?? 0) * 100)"
			:animated="busy.share === undefined"
			:striped="busy.share === undefined"
		/>
		<div v-if="writable" class="flex flex-wrap items-center gap-2">
			<input
				ref="input"
				type="file"
				multiple
				class="hidden"
				data-testid="attachment-input"
				@change="picked"
			/>
			<Button
				variant="secondary"
				data-testid="attachment-add"
				:disabled="!!busy"
				@click="input?.click()"
				>{{ t('attachments.add') }}</Button
			>
			<span class="text-sm">{{ t('attachments.drop') }}</span>
		</div>
		<Dialog
			:open="!!preview"
			@update:open="(open: boolean) => !open && closePreview()"
		>
			<DialogContent :title="preview?.name ?? ''">
				<img
					v-if="preview?.url"
					:src="preview.url"
					:alt="preview.name"
					data-testid="attachment-image"
					class="max-h-[70vh] max-w-full"
				/>
				<pre
					v-else-if="preview"
					data-testid="attachment-text"
					class="max-h-[70vh] overflow-auto whitespace-pre-wrap"
					>{{ preview.text }}</pre>
			</DialogContent>
		</Dialog>
	</section>
</template>
