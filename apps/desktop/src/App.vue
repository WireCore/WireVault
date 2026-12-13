<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		ConfirmDialog,
		LocaleProvider,
		Toaster,
	} from '@wirecore/wirelayer-vue';
	import RecoveryBanner from '@web/components/vault/RecoveryBanner.vue';
	import AgentApproval from './agent/AgentApproval.vue';
	import IpcApproval from './ipc/IpcApproval.vue';
	import PendingChanges from './PendingChanges.vue';
	import ConnectView from './views/ConnectView.vue';
	import { offline } from './offline';
	import { session } from './session';
	import { updates } from './updates';

	const { locale, t } = useI18n();
</script>

<template>
	<LocaleProvider :locale="locale">
		<ConnectView v-if="session.state !== 'connected'" />
		<template v-else>
			<RecoveryBanner />
			<Alert v-if="offline" status="warn" data-testid="offline">{{
				t('desktop.offline')
			}}</Alert>
			<Alert
				v-if="updates.status?.update"
				status="info"
				data-testid="update-notice"
				>{{
					t('desktop.updateAvailable', {
						version: updates.status.update.version,
					})
				}}</Alert
			>
			<PendingChanges />
			<RouterView />
		</template>
		<AgentApproval />
		<IpcApproval />
		<ConfirmDialog />
		<Toaster />
	</LocaleProvider>
</template>
