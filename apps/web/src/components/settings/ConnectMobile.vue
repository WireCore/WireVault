<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Button, QrCode } from '@wirecore/wirelayer-vue';
	import { useSessionStore } from '@wirevault/client/stores/session';

	// Only the address of this server: no token, no code. The app connects
	// through the web app's own page afterwards. The server's PUBLIC_URL
	// (`/api/v1/instance`), as behind a proxy the browser's address may be
	// one the phone cannot reach; the page's own origin without it.
	const { t } = useI18n();
	const session = useSessionStore();
	const shown = ref(false);
	const origin = computed(
		() => session.instance?.publicUrl || window.location.origin
	);
</script>

<template>
	<section data-testid="connect-mobile-settings" class="flex flex-col gap-3">
		<header class="flex min-w-0 flex-col gap-0.5">
			<h2 class="m-0 text-lg font-semibold tracking-tight">
				{{ t('mobileSettings.title') }}
			</h2>
			<p class="m-0 text-muted">{{ t('mobileSettings.hint') }}</p>
		</header>
		<div>
			<Button
				variant="secondary"
				data-testid="mobile-qr-toggle"
				:aria-pressed="shown"
				@click="shown = !shown"
				>{{
					shown ? t('mobileSettings.hide') : t('mobileSettings.show')
				}}</Button
			>
		</div>
		<QrCode
			v-if="shown"
			:value="origin"
			:label="t('mobileSettings.qrLabel')"
		/>
	</section>
</template>
