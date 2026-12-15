<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Checkbox,
		Dialog,
		DialogContent,
		Input,
		PasswordInput,
		Progress,
		SegmentedControl,
		SegmentedControlItem,
		Textarea,
	} from '@wirecore/wirelayer-vue';
	import { MAX_DAYS, MAX_TITLE_CHARS } from '@wirevault/client/lib/sendApi';
	import { useSendsStore } from '@wirevault/client/stores/sends';
	import { formatBytes } from '@wirevault/ui/attachments';
	import { useErrorText } from '@wirevault/ui/errorText';

	// A new Send: a text or a file, how long and how often it can be
	// opened, an optional password. Emits the link once it is uploaded.
	const open = defineModel<boolean>('open', { required: true });
	const emit = defineEmits<{ created: [link: string] }>();
	const { t, locale } = useI18n();
	const errorText = useErrorText();
	const sends = useSendsStore();

	const mode = ref<'text' | 'file'>('text');
	const title = ref('');
	const text = ref('');
	const file = ref<File | null>(null);
	const days = ref('7');
	const maxViews = ref('');
	const password = ref('');
	const hideSender = ref(false);
	const error = ref('');
	const share = ref<number | null>(null);

	watch(open, (now) => {
		if (!now) return;
		mode.value = 'text';
		title.value = text.value = maxViews.value = password.value = '';
		file.value = null;
		days.value = '7';
		hideSender.value = false;
		error.value = '';
	});

	const whole = (value: string, min: number, max: number) => {
		const n = Number(value);
		return Number.isInteger(n) && n >= min && n <= max ? n : null;
	};

	async function submit() {
		const d = whole(days.value, 1, MAX_DAYS);
		const views = maxViews.value ? whole(maxViews.value, 1, 1000) : 0;
		const content = mode.value === 'file' ? file.value : text.value;
		if (title.value.trim().length > MAX_TITLE_CHARS) {
			error.value = t('send.tooLong', { max: MAX_TITLE_CHARS });
			return;
		}
		if (d === null || views === null || !content) {
			error.value = t('errors.V-IP');
			return;
		}
		error.value = '';
		share.value = 0;
		try {
			const link = await sends.createSend(
				{
					title: title.value.trim(),
					...(mode.value === 'file'
						? { file: file.value! }
						: { text: text.value }),
					expiresAt: new Date(Date.now() + d * 86_400_000),
					maxViews: views || undefined,
					password: password.value || undefined,
					hideSender: hideSender.value,
				},
				(done) => (share.value = done)
			);
			open.value = false;
			emit('created', link);
		} catch (e) {
			const limit = (e as { limit?: number } | null)?.limit;
			error.value =
				(e as Error)?.message === 'SEND_TOO_LARGE' &&
				limit !== undefined
					? t('send.tooLarge', {
							max: formatBytes(limit, locale.value),
						})
					: errorText(e);
		} finally {
			share.value = null;
			password.value = '';
		}
	}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent :title="t('send.newSend')">
			<form class="flex flex-col gap-3" @submit.prevent="submit">
				<SegmentedControl
					v-model="mode"
					required
					:label="t('send.mode')"
					data-testid="send-mode"
				>
					<SegmentedControlItem value="text">{{
						t('send.kindText')
					}}</SegmentedControlItem>
					<SegmentedControlItem value="file">{{
						t('send.kindFile')
					}}</SegmentedControlItem>
				</SegmentedControl>
				<label class="flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('send.sendTitle')
					}}</span>
					<Input
						v-model="title"
						:maxlength="MAX_TITLE_CHARS"
						data-testid="send-title"
					/>
				</label>
				<label v-if="mode === 'text'" class="flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('send.text')
					}}</span>
					<Textarea
						v-model="text"
						data-testid="send-text"
						:rows="6"
					/>
				</label>
				<label v-else class="flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('send.file')
					}}</span>
					<input
						type="file"
						data-testid="send-file"
						@change="
							file =
								($event.target as HTMLInputElement)
									.files?.[0] ?? null
						"
					/>
				</label>
				<label class="flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('send.days')
					}}</span>
					<Input
						v-model="days"
						type="number"
						min="1"
						:max="MAX_DAYS"
						required
						data-testid="send-days"
					/>
				</label>
				<label class="flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('send.maxViews')
					}}</span>
					<Input
						v-model="maxViews"
						type="number"
						min="1"
						max="1000"
						data-testid="send-max-views"
					/>
				</label>
				<label class="flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('send.password')
					}}</span>
					<PasswordInput
						v-model="password"
						autocomplete="new-password"
						data-testid="send-password"
					/>
				</label>
				<label class="flex items-center gap-2">
					<Checkbox
						v-model:checked="hideSender"
						data-testid="send-hide-sender"
					/>
					<span>{{ t('send.hideSender') }}</span>
				</label>
				<Alert v-if="error" status="danger" data-testid="send-error">{{
					error
				}}</Alert>
				<Progress
					v-if="share !== null"
					:label="t('send.sealing')"
					:value="Math.round(share * 100)"
				/>
				<button type="submit" class="hidden" />
			</form>
			<template #footer>
				<Button
					data-testid="send-create"
					:disabled="share !== null"
					@click="submit"
					>{{ t('send.create') }}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
