<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { RouterLink } from 'vue-router';
	import { Banner, Button } from '@wirecore/wirelayer-vue';
	import { useSessionStore } from '@wirevault/client/stores/session';

	// `wirecloud` mode: the banner of an org WireCloud suspended, with the
	// end of its read-only time; reading and exporting still work.
	defineProps<{
		org: { id: string; name: string; readOnlyUntil?: string };
	}>();
	const { t } = useI18n();
	const session = useSessionStore();
</script>

<template>
	<Banner variant="warn">
		<span :data-testid="`suspended-${org.id}`">{{
			org.readOnlyUntil
				? t('wirecloud.suspendedOrg', {
						name: org.name,
						date: new Date(org.readOnlyUntil).toLocaleDateString(),
					})
				: t('wirecloud.suspendedOrgNoDate', { name: org.name })
		}}</span>
		<template #actions>
			<Button as-child variant="secondary" size="sm">
				<RouterLink :to="{ name: 'transfer' }">{{
					t('wirecloud.export')
				}}</RouterLink>
			</Button>
			<Button
				v-if="session.instance?.wirecloudAppUrl"
				as-child
				variant="secondary"
				size="sm"
			>
				<a :href="session.instance.wirecloudAppUrl">{{
					t('wirecloud.open')
				}}</a>
			</Button>
		</template>
	</Banner>
</template>
