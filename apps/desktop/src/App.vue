<script setup lang="ts">
	import { watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		ConfirmDialog,
		LocaleProvider,
		RecipesProvider,
		Toaster,
	} from '@wirecore/wirelayer-vue';
	import { recipes } from '@web/recipes';
	import RecoveryBanner from '@web/components/vault/RecoveryBanner.vue';
	import AgentApproval from './agent/AgentApproval.vue';
	import IpcApproval from './ipc/IpcApproval.vue';
	import DesktopBanners from './DesktopBanners.vue';
	import ConnectView from './views/ConnectView.vue';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { offline } from './offline';
	import { session } from './session';

	const { locale } = useI18n();
	const items = useItemsStore();

	// Back online: what waits goes out, whatever page is open.
	watch(offline, (now, before) => {
		if (before && !now) void items.flushPending();
	});
</script>

<template>
	<LocaleProvider :locale="locale">
		<RecipesProvider :recipes="recipes">
			<ConnectView v-if="session.state !== 'connected'" />
			<template v-else>
				<RecoveryBanner />
				<DesktopBanners />
				<RouterView />
			</template>
			<AgentApproval />
			<IpcApproval />
			<ConfirmDialog />
			<Toaster />
		</RecipesProvider>
	</LocaleProvider>
</template>
