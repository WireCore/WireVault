<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert } from '@wirecore/wirelayer-vue';
	import type { OrgInfo } from '@wirevault/client/stores/orgs';
	import Fingerprint from './Fingerprint.vue';

	const props = defineProps<{ org: OrgInfo }>();
	const { t } = useI18n();
	const ready = computed(
		() =>
			!!props.org.orgKey &&
			props.org.membership.key?.recovery?.orgKeyId ===
				props.org.orgKey.keyId
	);
</script>

<template>
	<Alert
		v-if="org.policy.recoveryEnabled"
		status="info"
		data-testid="recovery-notice"
	>
		<p>{{ t('orgs.recoveryNotice') }}</p>
		<template v-if="org.orgKey">
			<p>{{ t('orgs.orgKeyFingerprint') }}</p>
			<Fingerprint :public-key="org.orgKey.publicKey" />
		</template>
		<p data-testid="recovery-state">
			{{
				org.orgKey?.stale
					? t('orgs.recoveryRenewing')
					: ready
						? t('orgs.recoveryReady')
						: t('orgs.recoverySettingUp')
			}}
		</p>
	</Alert>
</template>
