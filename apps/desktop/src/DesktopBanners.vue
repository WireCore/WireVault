<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Banner, Button } from '@wirecore/wirelayer-vue';
	import PendingChanges from './PendingChanges.vue';
	import { offline } from './offline';
	import { installUpdate, updates } from './updates';

	// Above the page, over every signed-in screen. The stack is capped so
	// the page below stays in view in the smallest window.
	const { t } = useI18n();
</script>

<template>
	<div class="flex max-h-[30vh] flex-col gap-2 overflow-y-auto empty:hidden">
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
		<Banner
			v-if="updates.error === 'install'"
			variant="warn"
			data-testid="update-error"
			>{{ t('desktopSettings.updates.installFailed') }}</Banner
		>
		<PendingChanges />
	</div>
</template>
