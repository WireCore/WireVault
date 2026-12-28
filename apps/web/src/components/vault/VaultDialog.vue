<script setup lang="ts">
	import { ref, useTemplateRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ImagePlus, Vault } from '@lucide/vue';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		Input,
	} from '@wirecore/wirelayer-vue';
	import {
		useItemsStore,
		type VaultInfo,
	} from '@wirevault/client/stores/items';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { vaultIcon } from '../../lib/vaultIcon';

	// A new vault of the org `orgId`, or the name and picture of `vault`; a
	// private vault keeps its name.
	const props = defineProps<{
		mode: 'new' | 'rename';
		orgId?: string;
		vault?: VaultInfo;
	}>();
	const open = defineModel<boolean>('open', { required: true });
	const emit = defineEmits<{ created: [id: string] }>();
	const { t } = useI18n();
	const errorText = useErrorText();
	const items = useItemsStore();

	const name = ref('');
	const icon = ref<string | null>(null);
	const file = useTemplateRef('file');
	const error = ref('');
	const busy = ref(false);

	watch(open, (now) => {
		if (!now) return;
		error.value = '';
		const vault = props.mode === 'rename' ? props.vault : undefined;
		name.value = vault?.name ?? '';
		icon.value = vault?.icon ?? null;
	});

	async function pick(event: Event) {
		const input = event.target as HTMLInputElement;
		const chosen = input.files?.[0];
		// The same file can be chosen again.
		input.value = '';
		if (!chosen) return;
		error.value = '';
		try {
			icon.value = await vaultIcon(chosen);
		} catch {
			error.value = t('vault.iconUnreadable');
		}
	}

	async function submit() {
		busy.value = true;
		error.value = '';
		try {
			if (props.mode === 'new')
				emit(
					'created',
					await items.createVault(
						name.value.trim(),
						props.orgId,
						icon.value
					)
				);
			else {
				const { id, orgId, icon: before } = props.vault!;
				await items.updateVault(id, {
					...(orgId && { name: name.value.trim() }),
					...(icon.value !== (before ?? null) && {
						icon: icon.value,
					}),
				});
			}
			open.value = false;
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent
			:title="t(mode === 'new' ? 'vault.newVault' : 'vault.renameVault')"
		>
			<form class="flex flex-col gap-3" @submit.prevent="submit">
				<div class="flex items-center gap-4">
					<img
						v-if="icon"
						:src="icon"
						:alt="t('vault.icon')"
						class="size-16 shrink-0 rounded-xl object-cover"
						data-testid="vault-icon"
					/>
					<span
						v-else
						class="flex size-16 shrink-0 items-center justify-center rounded-xl bg-line text-muted"
						aria-hidden="true"
						><Vault class="size-7"
					/></span>
					<div class="flex flex-wrap gap-2">
						<Button
							variant="secondary"
							size="sm"
							:leading-icon="ImagePlus"
							data-testid="vault-icon-choose"
							@click="file?.click()"
							>{{ t('vault.iconChoose') }}</Button
						>
						<Button
							v-if="icon"
							variant="text"
							size="sm"
							data-testid="vault-icon-remove"
							@click="icon = null"
							>{{ t('vault.iconRemove') }}</Button
						>
					</div>
					<input
						ref="file"
						type="file"
						accept="image/png,image/jpeg,image/webp"
						class="hidden"
						data-testid="vault-icon-file"
						@change="pick"
					/>
				</div>
				<label
					v-if="mode === 'new' || vault?.orgId"
					class="flex flex-col gap-1"
				>
					<span class="text-sm font-medium">{{
						t('vault.vaultName')
					}}</span>
					<Input v-model="name" data-testid="vault-name" required />
				</label>
				<Alert v-if="error" status="danger" data-testid="vault-error">{{
					error
				}}</Alert>
				<p v-if="mode === 'new'" class="text-sm text-muted">
					{{ t('vault.newVaultHint') }}
				</p>
				<button type="submit" class="hidden" />
			</form>
			<template #footer>
				<Button
					variant="secondary"
					data-testid="vault-cancel"
					@click="open = false"
					>{{ t('organize.cancel') }}</Button
				>
				<Button
					data-testid="vault-submit"
					:disabled="busy || !name.trim()"
					@click="submit"
					>{{
						t(
							mode === 'new'
								? 'vault.newVault'
								: 'organize.folderSave'
						)
					}}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
