<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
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

	// A new vault of the org `orgId`, or the new name of `vault`.
	const props = defineProps<{
		mode: 'new' | 'rename';
		orgId?: string;
		vault?: VaultInfo;
	}>();
	const open = defineModel<boolean>('open', { required: true });
	const { t } = useI18n();
	const errorText = useErrorText();
	const items = useItemsStore();

	const name = ref('');
	const error = ref('');
	const busy = ref(false);

	watch(open, (now) => {
		if (!now) return;
		error.value = '';
		name.value = props.mode === 'rename' ? (props.vault?.name ?? '') : '';
	});

	async function submit() {
		busy.value = true;
		error.value = '';
		try {
			if (props.mode === 'new')
				await items.createVault(name.value.trim(), props.orgId);
			else await items.renameVault(props.vault!.id, name.value.trim());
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
				<label class="flex flex-col gap-1">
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
