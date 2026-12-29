<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Link } from '@lucide/vue';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		Input,
		PasswordInput,
		Progress,
		SegmentedControl,
		SegmentedControlItem,
		Switch,
		Textarea,
	} from '@wirecore/wirelayer-vue';
	import { MAX_DAYS, MAX_TITLE_CHARS } from '@wirevault/client/lib/sendApi';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useSendsStore } from '@wirevault/client/stores/sends';
	import { formatBytes } from '@wirevault/ui/attachments';
	import { useErrorText } from '@wirevault/ui/errorText';
	import FilePick from '../../send/FilePick.vue';

	// A new Send: a text or a file, how long and how often it can be
	// opened, an optional password. Emits the link once it is uploaded.
	const open = defineModel<boolean>('open', { required: true });
	const emit = defineEmits<{
		created: [link: string, details: { label: string; value: string }[]];
	}>();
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
	// The size of the chosen file and what this server takes, if it says.
	const session = useSessionStore();
	const fileHint = computed(() => {
		const max = session.instance?.sendMaxFileBytes;
		return [
			file.value && formatBytes(file.value.size, locale.value),
			max && t('send.fileMax', { max: formatBytes(max, locale.value) }),
		]
			.filter(Boolean)
			.join(', ');
	});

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
		const expiresAt = new Date(Date.now() + d * 86_400_000);
		try {
			const link = await sends.createSend(
				{
					title: title.value.trim(),
					...(mode.value === 'file'
						? { file: file.value! }
						: { text: text.value }),
					expiresAt,
					maxViews: views || undefined,
					password: password.value || undefined,
					hideSender: hideSender.value,
				},
				(done) => (share.value = done)
			);
			const until = expiresAt.toLocaleDateString(locale.value);
			open.value = false;
			emit('created', link, [
				...(title.value.trim()
					? [
							{
								label: t('send.detailTitle'),
								value: title.value.trim(),
							},
						]
					: []),
				{
					label: t('send.detailAvailable'),
					value: views
						? t('send.availableUntilMax', {
								date: until,
								max: views,
							})
						: t('send.expires', { date: until }),
				},
				{
					label: t('send.detailPassword'),
					value: t(
						password.value ? 'send.passwordYes' : 'send.passwordNo'
					),
				},
			]);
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
			<form class="flex flex-col gap-4" @submit.prevent="submit">
				<SegmentedControl
					v-model="mode"
					required
					:label="t('send.mode')"
					data-testid="send-mode"
					class="w-full"
				>
					<SegmentedControlItem
						value="text"
						class="flex-1 justify-center"
						>{{ t('send.kindText') }}</SegmentedControlItem
					>
					<SegmentedControlItem
						value="file"
						class="flex-1 justify-center"
						>{{ t('send.kindFile') }}</SegmentedControlItem
					>
				</SegmentedControl>
				<label class="flex flex-col gap-1.5">
					<span class="text-[13px] font-medium">{{
						t('send.sendTitle')
					}}</span>
					<Input
						v-model="title"
						:maxlength="MAX_TITLE_CHARS"
						data-testid="send-title"
					/>
				</label>
				<label v-if="mode === 'text'" class="flex flex-col gap-1.5">
					<span class="text-[13px] font-medium">{{
						t('send.text')
					}}</span>
					<Textarea
						v-model="text"
						data-testid="send-text"
						:rows="4"
					/>
				</label>
				<FilePick
					v-else
					v-model="file"
					testid="send-file"
					:prompt="t('send.pickFile')"
					:drop="t('send.dropFile')"
					:other="t('send.otherFile')"
					:hint="fileHint"
				/>
				<div class="grid gap-4 sm:grid-cols-2">
					<label class="flex min-w-0 flex-col gap-1.5">
						<span class="text-[13px] font-medium">{{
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
					<label class="flex min-w-0 flex-col gap-1.5">
						<span class="text-[13px] font-medium">{{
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
				</div>
				<label class="flex flex-col gap-1.5">
					<span class="text-[13px] font-medium">{{
						t('send.password')
					}}</span>
					<PasswordInput
						v-model="password"
						autocomplete="new-password"
						:placeholder="t('send.passwordPlaceholder')"
						data-testid="send-password"
					/>
				</label>
				<Switch
					v-model:checked="hideSender"
					data-testid="send-hide-sender"
					>{{ t('send.hideSender') }}</Switch
				>
				<Alert v-if="error" status="danger" data-testid="send-error">{{
					error
				}}</Alert>
				<Progress
					v-if="share !== null"
					:label="t('send.sealing')"
					:value="Math.round(share * 100)"
				/>
				<span class="text-[13px] leading-normal text-muted">{{
					t('send.linkOnce')
				}}</span>
				<button type="submit" class="hidden" />
			</form>
			<template #footer>
				<Button
					:leading-icon="Link"
					data-testid="send-create"
					:disabled="share !== null"
					@click="submit"
					>{{ t('send.create') }}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
