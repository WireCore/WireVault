<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import { checkForUpdates, installUpdate, updates } from '../updates';
	import SettingsCard from '@web/components/settings/SettingsCard.vue';

	const { t } = useI18n();
</script>

<template>
	<SettingsCard :title="t('desktopSettings.updates.title')">
		<p v-if="updates.status">
			{{
				t('desktopSettings.updates.current', {
					version: updates.status.current,
				})
			}}
		</p>
		<p v-if="updates.status?.enabled === false">
			{{
				t(
					updates.status.reason === 'config'
						? 'desktopSettings.updates.broken'
						: 'desktopSettings.updates.off'
				)
			}}
		</p>
		<template v-else>
			<template v-if="updates.status?.update">
				<p>
					{{
						t('desktopSettings.updates.found', {
							version: updates.status.update.version,
						})
					}}
				</p>
				<p
					v-if="updates.status.update.notes"
					class="whitespace-pre-line"
				>
					{{ updates.status.update.notes }}
				</p>
				<div>
					<Button
						:loading="updates.installing"
						@click="installUpdate"
						>{{ t('desktopSettings.updates.install') }}</Button
					>
				</div>
			</template>
			<p v-else-if="updates.status && !updates.status.failed">
				{{ t('desktopSettings.updates.latest') }}
			</p>
			<Alert v-if="updates.error" status="warn">{{
				t(`desktopSettings.updates.${updates.error}Failed`)
			}}</Alert>
			<div>
				<Button
					variant="secondary"
					:loading="updates.checking"
					@click="checkForUpdates(true)"
					>{{ t('desktopSettings.updates.check') }}</Button
				>
			</div>
		</template>
	</SettingsCard>
</template>
