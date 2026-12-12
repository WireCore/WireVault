<script lang="ts" setup>
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button } from '@wirecore/wirelayer-vue';

	// Filling, saving and passkeys need the scripts on every page, which the
	// background registers once the optional `<all_urls>` is granted
	// (entrypoints/background.ts). Asked here, from the user's click.
	const ALL = { origins: ['<all_urls>'] };
	const { t } = useI18n();
	// Unknown until checked: nothing shown.
	const granted = ref(true);

	onMounted(async () => {
		granted.value = await browser.permissions
			.contains(ALL)
			.catch(() => false);
	});

	// The request must come straight from the click (a user gesture, which
	// Firefox insists on), before anything else is awaited.
	function allow() {
		void browser.permissions
			.request(ALL)
			.then((yes) => (granted.value = yes))
			.catch(() => {});
	}
</script>

<template>
	<Alert v-if="!granted" status="info" data-testid="site-access">
		<p>{{ t('siteAccess.hint') }}</p>
		<Button class="mt-2" data-testid="site-access-allow" @click="allow">{{
			t('siteAccess.allow')
		}}</Button>
	</Alert>
</template>
