<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { RouterLink, useRoute } from 'vue-router';
	import AuthForm from '../components/AuthForm.vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import InviteInvalid from '../components/InviteInvalid.vue';
	import { useSessionStore } from '@wirevault/client/stores/session';

	const { t } = useI18n();
	const route = useRoute();
	const session = useSessionStore();

	const invite = computed(() => {
		const value = route.query.invite;
		return typeof value === 'string' ? value : undefined;
	});
	// With REGISTRATION=open an account needs no invitation.
	const needsInvite = computed(
		() => !invite.value && session.instance?.registration !== 'open'
	);
</script>

<template>
	<AuthLayout
		:width="needsInvite ? 380 : 420"
		:title="
			needsInvite ? t('auth.inviteInvalidTitle') : t('auth.registerTitle')
		"
		:subtitle="
			needsInvite
				? t('auth.inviteInvalidSubtitle')
				: t('auth.registerSubtitle')
		"
	>
		<InviteInvalid v-if="needsInvite" />
		<AuthForm v-else kind="register" :invite-token="invite" />
		<template v-if="!needsInvite" #footer>
			<RouterLink
				:to="{ name: 'login' }"
				class="text-primary font-semibold underline"
				>{{ t('auth.toLogin') }}</RouterLink
			>
		</template>
	</AuthLayout>
</template>
