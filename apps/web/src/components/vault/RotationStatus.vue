<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, confirm } from '@wirecore/wirelayer-vue';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useRotationStore } from '@wirevault/client/stores/rotation';
	import { useErrorText } from '@wirevault/ui/errorText';

	// The rotation of a vault, team, org, own membership key (`id`: the
	// org) or one item's key: running (with progress, when this device
	// rotates), pending, or, with `showError`, failed. `stale`: the key is
	// due; `rotating`: the server says a rotation runs (maybe on another
	// device).
	// Two roots (status line and error): a class from the parent goes to both.
	defineOptions({ inheritAttrs: false });
	const props = defineProps<{
		kind: 'org' | 'membership' | 'team' | 'vault' | 'item';
		id: string;
		stale?: boolean;
		rotating?: boolean;
		showError?: boolean;
	}>();
	const { t } = useI18n();
	const errorText = useErrorText();
	const rotation = useRotationStore();
	const items = useItemsStore();

	const progress = computed(() => {
		const p = rotation.progress;
		return p?.kind === props.kind && p.id === props.id ? p : null;
	});
	const text = computed(() =>
		progress.value
			? t('rotation.progress', {
					done: progress.value.done,
					total: progress.value.total,
				})
			: props.rotating
				? t('rotation.running')
				: props.stale
					? t(
							props.kind === 'membership'
								? 'rotation.membershipPending'
								: 'rotation.pending'
						)
					: ''
	);

	// The failure of this subject only. An item that cannot move names
	// itself and its vault; one of another vault is not shown here.
	const error = computed(() => {
		const e = rotation.errorOf(props.kind, props.id) as {
			itemId?: string;
			vaultId?: string;
		} | null;
		return e?.vaultId && e.vaultId !== props.id ? undefined : e;
	});
	const blocked = computed(() => error.value?.itemId);
	const failure = computed(() => {
		if (!props.showError || !error.value) return '';
		const id = blocked.value;
		if (!id) return errorText(error.value);
		const title = items.items.get(id)?.item.title;
		return title
			? t('rotation.blockedItem', { item: title })
			: t('rotation.blockedUnnamed', { item: id });
	});
	const canPurge = computed(
		() =>
			props.kind === 'vault' &&
			!!blocked.value &&
			items.vaults.find((v) => v.id === props.id)?.role === 'manage'
	);
	const purgeError = ref('');

	// Only items in the trash can be deleted permanently.
	async function purge() {
		const id = blocked.value!;
		const title = items.items.get(id)?.item.title;
		const sure = await confirm({
			title: t('rotation.purgeTitle'),
			description: `${title ? `"${title}": ` : `${id}: `}${t('rotation.purgeBody')}`,
			confirmLabel: t('rotation.purge'),
			cancelLabel: t('twoFactor.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		purgeError.value = '';
		try {
			const entry = items.items.get(id) ?? items.unreadable.get(id);
			if (!entry?.deletedAt) await items.trash(id);
			await items.purge(id);
			await rotation.run();
		} catch (e) {
			purgeError.value = errorText(e);
		}
	}
</script>

<template>
	<span
		v-if="text"
		v-bind="$attrs"
		role="status"
		data-testid="rotation-status"
		>{{ text }}</span
	>
	<Alert
		v-if="failure"
		v-bind="$attrs"
		status="danger"
		data-testid="rotation-error"
	>
		<p>{{ failure }}</p>
		<p v-if="purgeError">{{ purgeError }}</p>
		<div class="flex gap-2">
			<Button
				size="sm"
				variant="secondary"
				data-testid="rotation-retry"
				@click="rotation.run()"
				>{{ t('rotation.retry') }}</Button
			>
			<Button
				v-if="canPurge"
				size="sm"
				variant="secondary"
				data-testid="rotation-purge"
				@click="purge"
				>{{ t('rotation.purge') }}</Button
			>
		</div>
	</Alert>
</template>
