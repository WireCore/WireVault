<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Checkbox, Field, Input } from '@wirecore/wirelayer-vue';
	import { autoLockMinutes, setAutoLockMinutes } from '../autoLock';
	import { session } from '../session';
	import SettingsCard from '@web/components/settings/SettingsCard.vue';

	// Shown only while connected: server and account are set.
	const { t } = useI18n();
	const account = { server: session.server!, userId: session.userId! };
	const stored = autoLockMinutes(account);
	const minutes = ref(String(stored || 15));
	const onlyOnQuit = ref(stored === 0);

	// An invalid number keeps the stored value; an empty field or 0 is not
	// "only on quit".
	watch([minutes, onlyOnQuit], ([value, quit]) =>
		setAutoLockMinutes(account, quit ? 0 : Number(value) || NaN)
	);
</script>

<template>
	<SettingsCard :title="t('desktopSettings.autoLock.title')">
		<Field :label="t('desktopSettings.autoLock.minutes')">
			<Input
				v-model="minutes"
				type="number"
				min="1"
				max="240"
				:disabled="onlyOnQuit"
				data-testid="auto-lock"
			/>
		</Field>
		<Checkbox v-model:checked="onlyOnQuit" data-testid="auto-lock-quit">{{
			t('desktopSettings.autoLock.quit')
		}}</Checkbox>
	</SettingsCard>
</template>
