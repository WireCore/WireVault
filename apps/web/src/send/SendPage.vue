<script setup lang="ts">
	import { Alert, LocaleProvider } from '@wirecore/wirelayer-vue';
	import type { CryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import RequestPublicView from '../views/RequestPublicView.vue';
	import SendPublicView from '../views/SendPublicView.vue';
	import { locale, t } from './i18n';

	defineProps<{
		kind?: 's' | 'r';
		id: string;
		linkKey: Uint8Array | null;
		crypto: CryptoApi;
	}>();
	document.documentElement.lang = locale;
</script>

<template>
	<LocaleProvider :locale="locale">
		<main class="mx-auto flex max-w-2xl flex-col gap-6 p-6">
			<h1 class="text-xl font-semibold">{{ t('title') }}</h1>
			<SendPublicView
				v-if="kind === 's'"
				:id="id"
				:link-key="linkKey"
				:crypto="crypto"
			/>
			<RequestPublicView
				v-else-if="kind === 'r'"
				:id="id"
				:public-key="linkKey"
				:crypto="crypto"
			/>
			<Alert v-else status="info">{{ t('invalid') }}</Alert>
		</main>
	</LocaleProvider>
</template>
