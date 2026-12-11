<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Alert } from '@wirecore/wirelayer-vue';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';

	// `wirecloud` mode: what WireCloud suspended (readable, not writable) and
	// the orgs whose `members` limit kept the user out.
	const { t } = useI18n();
	const items = useItemsStore();
	const orgs = useOrgsStore();
</script>

<template>
	<div class="flex flex-col gap-2">
		<Alert
			v-if="items.wirecloud?.privateSuspended"
			status="warn"
			data-testid="suspended-private"
			>{{ t('wirecloud.suspendedPrivate') }}</Alert
		>
		<template v-for="o in orgs.orgs" :key="o.id">
			<Alert
				v-if="o.wirecloud?.suspended"
				status="warn"
				:data-testid="`suspended-${o.id}`"
				>{{ t('wirecloud.suspendedOrg', { name: o.name }) }}</Alert
			>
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
