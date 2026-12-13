<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { useAppHost } from '../host';

	// The desktop app in place of an action that needs a fresh cookie
	// session or `/api/auth`: the same page of the web app, in the browser.
	defineProps<{ path: string; label?: string }>();
	const { t } = useI18n();
	const host = useAppHost();
</script>

<template>
	<!-- A link out of the app, styled as the web app's links; long labels wrap. -->
	<button
		type="button"
		class="text-primary text-left underline"
		data-testid="open-web-app"
		@click="host.openWebApp(path)"
	>
		{{ label ?? t('host.openWebApp') }}
	</button>
</template>
