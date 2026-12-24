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
		NativeSelect,
	} from '@wirecore/wirelayer-vue';
	import { MAX_DAYS, MAX_TITLE_CHARS } from '@wirevault/client/lib/sendApi';
	import { canWrite } from '@wirevault/client/model';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useSendsStore } from '@wirevault/client/stores/sends';
	import { useErrorText } from '@wirevault/ui/errorText';

	// A new Reverse Send request into a vault with write access. Emits the
	// link (with the request's public key) once it exists.
	const open = defineModel<boolean>('open', { required: true });
	const emit = defineEmits<{ created: [link: string] }>();
	const { t } = useI18n();
	const errorText = useErrorText();
	const items = useItemsStore();
	const sends = useSendsStore();

	const vaults = computed(() =>
		items.vaults
			.filter((v) => canWrite(items.vaults, v.id))
			.map((v) => ({ value: v.id, label: v.name }))
	);
	const vaultId = ref('');
	const days = ref('7');
	const max = ref('1');
	const label = ref('');
	const error = ref('');
	const busy = ref(false);

	watch(open, (now) => {
		if (!now) return;
		vaultId.value = vaults.value[0]?.value ?? '';
		days.value = '7';
		max.value = '1';
		label.value = '';
		error.value = '';
	});

	const whole = (value: string, min: number, top: number) => {
		const n = Number(value);
		return Number.isInteger(n) && n >= min && n <= top ? n : null;
	};

	async function submit() {
		const d = whole(days.value, 1, MAX_DAYS);
		const m = whole(max.value, 1, 20);
		if (d === null || m === null || !vaultId.value) {
			error.value = t('errors.V-IP');
			return;
		}
		if (label.value.trim().length > MAX_TITLE_CHARS) {
			error.value = t('send.tooLong', { max: MAX_TITLE_CHARS });
			return;
		}
		busy.value = true;
		error.value = '';
		try {
			const link = await sends.createRequest(
				vaultId.value,
				new Date(Date.now() + d * 86_400_000),
				m,
				label.value.trim()
			);
			open.value = false;
			emit('created', link);
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent :title="t('send.newRequest')">
			<form class="flex flex-col gap-4" @submit.prevent="submit">
				<label class="flex flex-col gap-1.5">
					<span class="text-[13px] font-medium">{{
						t('send.label')
					}}</span>
					<Input
						v-model="label"
						:maxlength="MAX_TITLE_CHARS"
						data-testid="request-label"
					/>
				</label>
				<div class="flex flex-col gap-1.5">
					<label class="flex flex-col gap-1.5">
						<span class="text-[13px] font-medium">{{
							t('send.vaultFor')
						}}</span>
						<NativeSelect
							v-model="vaultId"
							:items="vaults"
							:aria-label="t('send.vaultFor')"
							data-testid="request-vault"
						/>
					</label>
					<span class="text-[13px] leading-normal text-muted">{{
						t('send.vaultHint')
					}}</span>
				</div>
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
							data-testid="request-days"
						/>
					</label>
					<label class="flex min-w-0 flex-col gap-1.5">
						<span class="text-[13px] font-medium">{{
							t('send.maxSubmissions')
						}}</span>
						<Input
							v-model="max"
							type="number"
							min="1"
							max="20"
							required
							data-testid="request-max"
						/>
					</label>
				</div>
				<Alert
					v-if="error"
					status="danger"
					data-testid="request-error"
					>{{ error }}</Alert
				>
				<button type="submit" class="hidden" />
			</form>
			<template #footer>
				<Button variant="outline" @click="open = false">{{
					t('send.cancel')
				}}</Button>
				<Button
					:leading-icon="Link"
					data-testid="request-create"
					:disabled="busy || !vaultId"
					@click="submit"
					>{{ t('send.create') }}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
