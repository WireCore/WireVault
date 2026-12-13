<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import {
		ConfirmDialog,
		LocaleProvider,
		Toaster,
	} from '@wirecore/wirelayer-vue';
	import RecoveryBanner from '@web/components/vault/RecoveryBanner.vue';
	import ConnectView from './views/ConnectView.vue';
	import { session } from './session';

	const { locale } = useI18n();
</script>

<template>
	<LocaleProvider :locale="locale">
		<ConnectView v-if="session.state !== 'connected'" />
		<template v-else>
			<RecoveryBanner />
			<RouterView />
		</template>
		<ConfirmDialog />
		<Toaster />
	</LocaleProvider>
</template>
