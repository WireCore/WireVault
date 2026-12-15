<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import Fingerprint from '../org/Fingerprint.vue';

	// Where an item shared with me comes from: who shared it, from which org
	// (or a private vault), my role, and the fingerprint of the sharer's key
	// that opened it, to compare out of band.
	const props = defineProps<{ id: string }>();
	const { t } = useI18n();
	const items = useItemsStore();
	const orgs = useOrgsStore();
	const info = computed(() => items.shared.get(props.id));
	const origin = computed(() => {
		const i = info.value;
		if (!i) return '';
		const name = i.sharer.name || i.sharer.email;
		return i.orgId
			? t('itemShare.originOrg', {
					name,
					org:
						orgs.orgs.find((o) => o.id === i.orgId)?.name ??
						i.orgId,
				})
			: t('itemShare.originPrivate', { name });
	});
</script>

<template>
	<div
		v-if="info"
		data-testid="shared-origin"
		class="flex flex-col gap-1 text-sm"
	>
		<span>{{ origin }} ({{ t(`vault.roles.${info.role}`) }})</span>
		<span class="flex flex-wrap items-center gap-1"
			>{{ t('itemShare.sharerKey') }}
			<Fingerprint :public-key="info.sharer.publicKey"
		/></span>
	</div>
</template>
