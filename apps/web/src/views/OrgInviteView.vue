<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import AuthForm from '../components/AuthForm.vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import { useErrorText } from '../components/vault/errorText';
	import { authClient } from '../lib/authClient';
	import { errorCode } from '../lib/errors';
	import { orgCall } from '../lib/orgAuth';
	import { useItemsStore } from '../stores/items';
	import { useSessionStore } from '../stores/session';

	type Invitation = {
		organizationId: string;
		organizationName: string;
		role: string;
		email: string;
		status: string;
	};

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const errorText = useErrorText();
	const session = useSessionStore();
	const items = useItemsStore();

	const id = computed(() => String(route.params.invitationId));
	// The address from the invitation mail may come along as `?email=`.
	const email = computed(() =>
		typeof route.query.email === 'string' ? route.query.email : undefined
	);
	const mode = ref<'register' | 'login'>('register');
	const invitation = ref<Invitation | null>(null);
	// `wrong`: the invitation is for another address; `invalid`: unknown,
	// expired or withdrawn.
	const problem = ref<'wrong' | 'invalid' | null>(null);
	const error = ref('');
	const busy = ref(false);

	// Signing in on this very page sets the user too.
	watch(() => session.user, load, { immediate: true });

	async function load() {
		invitation.value = null;
		problem.value = null;
		// The router lets only signed-out visitors in without keys.
		if (!session.user) return;
		try {
			const data = await orgCall<Invitation>(
				authClient.organization.getInvitation({
					query: { id: id.value },
				})
			);
			if (data.status === 'pending') invitation.value = data;
			else problem.value = 'invalid';
		} catch (e) {
			problem.value =
				(e as { status?: number }).status === 403 ||
				errorCode(e) === 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION'
					? 'wrong'
					: 'invalid';
		}
	}

	// Accepting makes us a member; the sync then shows the org and this
	// client creates the membership key (orgs store, `afterSync`).
	async function join() {
		busy.value = true;
		error.value = '';
		try {
			await orgCall(
				authClient.organization.acceptInvitation({
					invitationId: id.value,
				})
			);
			await items.load();
			await router.push({
				name: 'org',
				params: { orgId: invitation.value!.organizationId },
			});
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}

	async function signOut() {
		await session.signOut();
		await router.push({
			name: 'org-invite',
			params: { invitationId: id.value },
		});
	}
</script>

<template>
	<AuthLayout :title="t('orgs.joinTitle')" :subtitle="t('orgs.joinSubtitle')">
		<template v-if="!session.user">
			<AuthForm
				:key="mode"
				:kind="mode"
				:org-invitation-id="id"
				:email="email"
			/>
			<Button
				variant="secondary"
				data-testid="invite-switch"
				@click="mode = mode === 'register' ? 'login' : 'register'"
				>{{
					mode === 'register'
						? t('auth.toLogin')
						: t('orgs.toRegister')
				}}</Button
			>
		</template>
		<template v-else-if="problem === 'wrong'">
			<Alert status="warn" data-testid="invite-wrong">{{
				t('orgs.wrongAccount', { email: session.user.email })
			}}</Alert>
			<Button variant="secondary" @click="signOut">{{
				t('settings.signOut')
			}}</Button>
		</template>
		<Alert
			v-else-if="problem"
			status="danger"
			data-testid="invite-invalid"
			>{{ t('errors.I-IV') }}</Alert
		>
		<div v-else-if="invitation" class="flex flex-col gap-4">
			<p data-testid="invite-summary">
				{{
					t('orgs.joinSummary', {
						org: invitation.organizationName,
						role: t(`orgs.roles.${invitation.role}`),
					})
				}}
			</p>
			<Alert status="info">{{ t('orgs.joinCompare') }}</Alert>
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<Button :loading="busy" data-testid="invite-join" @click="join">{{
				t('orgs.join')
			}}</Button>
		</div>
	</AuthLayout>
</template>
