<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert } from '@wirecore/wirelayer-vue';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import SuspendedOrgAlert from '../org/SuspendedOrgAlert.vue';

	// `wirecloud` mode: what WireCloud suspended (readable, not writable) and
	// the orgs whose `members` limit kept the user out.
	const { t } = useI18n();
	const items = useItemsStore();
	const orgs = useOrgsStore();
	// Nothing to say: no element (and no padding) at all.
	const any = computed(
		() =>
			!!items.wirecloud?.privateSuspended ||
			orgs.orgs.some((o) => o.wirecloud?.suspended) ||
			!!items.wirecloud?.refusedOrgs.length
	);
</script>

<template>
	<div v-if="any" class="flex flex-col gap-2">
		<Alert
			v-if="items.wirecloud?.privateSuspended"
			status="warn"
			data-testid="suspended-private"
			>{{ t('wirecloud.suspendedPrivate') }}</Alert
		>
		<template v-for="o in orgs.orgs" :key="o.id">
			<SuspendedOrgAlert v-if="o.wirecloud?.suspended" :org="o" />
		</template>
		<Alert
			v-for="r in items.wirecloud?.refusedOrgs ?? []"
			:key="r.orgId"
			status="info"
			:data-testid="`refused-${r.orgId}`"
			>{{ t('wirecloud.refusedOrg', { name: r.name }) }}</Alert
		>
	</div>
</template>
