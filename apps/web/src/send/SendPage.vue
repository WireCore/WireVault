<script setup lang="ts">
	import { LocaleProvider } from '@wirecore/wirelayer-vue';
	import type { CryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import WvLogo from '@wirevault/ui/Logo.vue';
	import RequestPublicView from '../views/RequestPublicView.vue';
	import SendPublicView from '../views/SendPublicView.vue';
	import { locale, t } from './i18n';
	import PublicCard from './PublicCard.vue';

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
		<main
			class="flex min-h-screen flex-col items-center justify-center gap-7 bg-bg-2 px-5 py-10 text-fg"
		>
			<div class="flex items-center gap-2.5">
				<WvLogo :size="40" />
				<span class="text-[19px] font-bold tracking-tight"
					>WireVault</span
				>
			</div>
			<div class="w-full">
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
				<PublicCard v-else :title="t('goneTitle')">
					<p class="m-0 text-sm leading-normal text-muted">
						{{ t('invalid') }}
					</p>
				</PublicCard>
			</div>
			<span class="text-center text-xs leading-normal text-muted">{{
				t('footer')
			}}</span>
		</main>
	</LocaleProvider>
</template>
