<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import {
		Banner,
		Button,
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
	import { installUpdate, updates } from './updates';

	const { locale, t } = useI18n();
</script>

<template>
	<LocaleProvider :locale="locale">
		<ConnectView v-if="session.state !== 'connected'" />
		<template v-else>
			<RecoveryBanner />
			<Banner v-if="offline" variant="warn" data-testid="offline">{{
				t('desktop.offline')
			}}</Banner>
			<Banner
				v-if="updates.status?.update"
				variant="info"
				data-testid="update-notice"
			>
				{{
					t('desktop.updateAvailable', {
						version: updates.status.update.version,
					})
				}}
				<template #actions>
					<Button
						size="sm"
						:loading="updates.installing"
						@click="installUpdate"
						>{{ t('desktopSettings.updates.install') }}</Button
					>
				</template>
			</Banner>
			<PendingChanges />
			<RouterView />
		</template>
		<AgentApproval />
		<IpcApproval />
		<ConfirmDialog />
		<Toaster />
	</LocaleProvider>
</template>
