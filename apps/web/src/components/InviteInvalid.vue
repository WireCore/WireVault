<script setup lang="ts">
	import { useI18n } from 'vue-i18n';

	// Board "Einladung-ungueltig": the body and the way out. The heading and
	// subtitle are the page's (`auth.inviteInvalidTitle`, `…Subtitle`).
	const { t } = useI18n();
</script>

<template>
	<div class="flex flex-col gap-5" data-testid="invite-invalid">
		<p class="m-0">{{ t('auth.inviteInvalidBody') }}</p>
		<RouterLink :to="{ name: 'login' }">{{
			t('auth.toLoginPage')
		}}</RouterLink>
	</div>
</template>
