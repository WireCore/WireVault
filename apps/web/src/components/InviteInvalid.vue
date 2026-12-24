<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import { Button } from '@wirecore/wirelayer-vue';

	// Board "Einladung-ungueltig": the body and the way out. The heading and
	// subtitle are the page's (`auth.inviteInvalidTitle`, `…Subtitle`).
	const { t } = useI18n();
	const router = useRouter();
</script>

<template>
	<div class="flex flex-col gap-5" data-testid="invite-invalid">
		<p class="m-0">{{ t('auth.inviteInvalidBody') }}</p>
		<Button size="lg" block @click="router.push({ name: 'login' })">{{
			t('auth.toLoginPage')
		}}</Button>
	</div>
</template>
