<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Download } from '@lucide/vue';
	import {
		Alert,
		Button,
		CopyButton,
		Dialog,
		DialogContent,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import type { SendRequestDto } from '@wirevault/client/lib/sendApi';
	import {
		useSendsStore,
		type Waiting,
	} from '@wirevault/client/stores/sends';
	import { formatBytes } from '@wirevault/ui/attachments';
	import { saveFile } from '../../lib/transfer';
	import { plainSize } from '../../send/model';

	// The waiting submissions of a request, opened for a look: a text is
	// shown, a file only offered for download. Each is taken in or discarded
	// on its own; `settled` names it.
	const request = defineModel<SendRequestDto | null>('request', {
		required: true,
	});
	const props = defineProps<{
		title: string;
		reason: (e: unknown) => string;
	}>();
	const emit = defineEmits<{ settled: [submissionId: string] }>();
	const { t, locale } = useI18n();
	const sends = useSendsStore();

	const waiting = ref<Waiting[]>([]);
	const loading = ref(false);
	const busy = ref(false);
	const error = ref('');

	watch(request, async (now) => {
		waiting.value = [];
		error.value = '';
		if (!now) return;
		loading.value = true;
		try {
			const opened = await sends.openSubmissions(now);
			// Closed meanwhile, or another request: not kept.
			if (request.value === now) waiting.value = opened;
		} catch (e) {
			if (request.value === now) error.value = props.reason(e);
		} finally {
			if (request.value === now) loading.value = false;
		}
	});

	async function run(action: (r: SendRequestDto) => Promise<unknown>) {
		if (busy.value || !request.value) return;
		busy.value = true;
		error.value = '';
		try {
			await action(request.value);
		} catch (e) {
			error.value = props.reason(e);
		} finally {
			busy.value = false;
		}
	}

	function settle(id: string) {
		emit('settled', id);
		waiting.value = waiting.value.filter((w) => w.submission.id !== id);
		if (!waiting.value.length) request.value = null;
	}

	const save = (w: Waiting) =>
		run(async (r) => {
			const file = await sends.submissionFile(r, w.submission);
			// Never a type the browser would render.
			if (file)
				saveFile(
					file.name,
					new Blob([file.data], { type: 'application/octet-stream' })
				);
		});

	const take = (id: string) =>
		run(async (r) => {
			const { failed } = await sends.intake(r, id);
			if (failed.length) throw failed[0].error;
			settle(id);
		});

	async function discard(id: string) {
		const sure = await confirm({
			title: t('send.discardTitle'),
			description: t('send.discardBody'),
			confirmLabel: t('send.discard'),
			cancelLabel: t('send.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		await run(async (r) => {
			await sends.discardSubmission(r.id, id);
			settle(id);
		});
	}
</script>

<template>
	<Dialog
		:open="!!request"
		@update:open="(open: boolean) => !open && (request = null)"
	>
		<DialogContent :title="title">
			<div class="flex flex-col gap-4">
				<Alert
					v-if="error"
					status="danger"
					data-testid="submissions-error"
					>{{ error }}</Alert
				>
				<p v-if="loading" role="status" class="m-0 text-muted">
					{{ t('send.opening') }}
				</p>
				<p v-else-if="!waiting.length && !error" class="m-0 text-muted">
					{{ t('send.noneWaiting') }}
				</p>
				<ul class="m-0 flex list-none flex-col gap-4 p-0">
					<li
						v-for="w in waiting"
						:key="w.submission.id"
						data-testid="submission"
						class="flex flex-col gap-2.5 rounded-xl border border-line p-3.5"
					>
						<span class="text-[13px] text-muted">{{
							[
								new Date(w.submission.createdAt).toLocaleString(
									locale
								),
								formatBytes(
									plainSize(w.submission.size),
									locale
								),
							].join(', ')
						}}</span>
						<p v-if="w.error" class="m-0 text-sm">
							{{ reason(w.error) }}
						</p>
						<div
							v-else-if="w.text !== undefined"
							class="flex items-start gap-2"
						>
							<pre
								data-testid="submission-text"
								class="m-0 max-h-[40vh] min-w-0 flex-1 overflow-auto rounded-xl border border-line bg-bg-2 px-3.5 py-3 font-mono text-sm leading-[1.7] whitespace-pre-wrap [overflow-wrap:anywhere]"
								>{{ w.text }}</pre>
							<CopyButton
								:value="w.text"
								:label="t('send.copy')"
							/>
						</div>
						<div v-else class="flex items-center gap-3">
							<span
								data-testid="submission-file"
								class="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]"
								>{{ w.fileName }}</span
							>
							<Button
								variant="outline"
								size="sm"
								:leading-icon="Download"
								data-testid="submission-download"
								:disabled="busy"
								@click="save(w)"
								>{{ t('send.download') }}</Button
							>
						</div>
						<div class="flex flex-wrap justify-end gap-2">
							<Button
								variant="outline"
								size="sm"
								data-testid="submission-discard"
								:disabled="busy"
								@click="discard(w.submission.id)"
								>{{ t('send.discard') }}</Button
							>
							<Button
								v-if="!w.error"
								size="sm"
								data-testid="submission-take"
								:disabled="busy"
								@click="take(w.submission.id)"
								>{{ t('send.take') }}</Button
							>
						</div>
					</li>
				</ul>
			</div>
		</DialogContent>
	</Dialog>
</template>
