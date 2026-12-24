<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		RadioGroup,
		RadioGroupItem,
		Switch,
	} from '@wirecore/wirelayer-vue';
	import {
		extension,
		removePairing,
		setExtensionEnabled,
		setTrust,
	} from '../ipc/extension';
	import { session } from '../session';
	import SettingsCard from '@web/components/settings/SettingsCard.vue';

	// "Mit der Browser-Extension zusammenarbeiten": pairing, unlocking the
	// extension from the app, and how an unlock is approved.
	const { t } = useI18n();
	const mode = computed({
		get: () => (extension.settings.trust ? 'trust' : 'ask'),
		set: (value: string) => setTrust(value === 'trust'),
	});
</script>

<template>
	<SettingsCard
		:title="t('desktopSettings.extension.title')"
		:hint="t('desktopSettings.extension.hint')"
	>
		<p class="m-0 text-sm text-muted">
			{{ t('desktopSettings.extension.text') }}
		</p>
		<Alert
			v-if="session.noKeystore"
			status="warn"
			data-testid="extension-no-keystore"
			>{{ t('desktopSettings.extension.noKeystore') }}</Alert
		>
		<Switch
			:checked="extension.enabled"
			data-testid="extension-enabled"
			@update:checked="setExtensionEnabled"
			>{{ t('desktopSettings.extension.enable') }}</Switch
		>
		<Alert
			v-if="extension.status?.error"
			status="warn"
			data-testid="extension-error"
			>{{
				t(`desktopSettings.ipc.errors.${extension.status.error}`, {
					address: extension.status.address ?? '',
				})
			}}</Alert
		>
		<template v-if="extension.enabled">
			<RadioGroup
				v-model="mode"
				:label="t('desktopSettings.extension.mode')"
				data-testid="extension-mode"
			>
				<RadioGroupItem value="ask" data-testid="extension-ask">{{
					t('desktopSettings.extension.ask')
				}}</RadioGroupItem>
				<RadioGroupItem value="trust" data-testid="extension-trust">{{
					t('desktopSettings.extension.trust')
				}}</RadioGroupItem>
			</RadioGroup>
			<p class="m-0 text-sm text-muted">
				{{ t('desktopSettings.extension.trustNote') }}
			</p>
			<h3 class="m-0 font-semibold">
				{{ t('desktopSettings.extension.paired') }}
			</h3>
			<p
				v-if="!extension.settings.pairings.length"
				data-testid="extension-none"
			>
				{{ t('desktopSettings.extension.none') }}
			</p>
			<ul class="m-0 flex list-none flex-col gap-2 p-0">
				<li
					v-for="pairing in extension.settings.pairings"
					:key="pairing.id"
					class="flex items-center justify-between gap-2 rounded-xl border border-line px-3 py-2.5"
					data-testid="extension-pairing"
				>
					<span
						class="min-w-0 font-semibold [overflow-wrap:anywhere]"
						>{{ pairing.label }}</span
					>
					<Button
						variant="secondary"
						data-testid="extension-unpair"
						@click="removePairing(pairing.id)"
						>{{ t('desktopSettings.extension.unpair') }}</Button
					>
				</li>
			</ul>
		</template>
	</SettingsCard>
</template>
