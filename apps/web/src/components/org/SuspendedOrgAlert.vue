<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Alert } from '@wirecore/wirelayer-vue';

	// `wirecloud` mode: the banner of an org WireCloud suspended, with the
	// end of its read-only time.
	defineProps<{
		org: { id: string; name: string; readOnlyUntil?: string };
	}>();
	const { t } = useI18n();
</script>

<template>
	<Alert status="warn" :data-testid="`suspended-${org.id}`">{{
		t('wirecloud.suspendedOrg', {
			name: org.name,
			date: new Date(org.readOnlyUntil ?? '').toLocaleDateString(),
		})
	}}</Alert>
</template>
