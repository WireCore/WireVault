<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import AuthForm from '../components/AuthForm.vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import InviteInvalid from '../components/InviteInvalid.vue';
	import Fingerprint from '../components/org/Fingerprint.vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { authClient } from '../lib/authClient';
	import { orgCall } from '@wirevault/client/lib/orgAuth';
	import {
		getOrgInvitation,
		type OrgInvitationInfo,
	} from '@wirevault/client/lib/orgApi';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useSessionStore } from '@wirevault/client/stores/session';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const errorText = useErrorText();
	const session = useSessionStore();
	const items = useItemsStore();

	const id = computed(() => String(route.params.invitationId));
	const mode = ref<'register' | 'login'>('register');
	// The public lookup: for every state, signed in or not.
	const info = ref<OrgInvitationInfo | null>(null);
	// Unknown, used, withdrawn or expired (404 I-IV).
	const invalid = ref(false);
	const error = ref('');
	const busy = ref(false);

	onMounted(async () => {
		try {
			info.value = await getOrgInvitation(id.value);
		} catch {
			invalid.value = true;
		}
	});

	// The invitation is for another address than the signed-in account.
	const wrong = computed(
		() =>
			!!session.user &&
			!!info.value &&
			session.user.email.toLowerCase() !== info.value.email.toLowerCase()
	);

	// Accepting makes us a member; the sync then shows the org and this
	// client creates the membership key (orgs store, `afterSync`).
	async function join() {
		busy.value = true;
		error.value = '';
		let orgId: string | undefined;
		try {
			const accepted = await orgCall<{
				member?: { organizationId?: string };
			}>(() =>
				authClient.organization.acceptInvitation({
					invitationId: id.value,
				})
			);
			orgId = accepted.member?.organizationId;
		} catch (e) {
			error.value = errorText(e);
			busy.value = false;
			return;
		}
		// The invitation is used up: a failing sync is reported on the org
		// page, which loads again.
		await items.load().catch(() => {});
		busy.value = false;
		await router.push(
			orgId ? { name: 'org', params: { orgId } } : { name: 'orgs' }
		);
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
	<AuthLayout
		:title="
			invalid
				? t('auth.inviteInvalidTitle')
				: info
					? t('orgs.joinTitleOrg', { org: info.orgName })
					: t('orgs.joinTitle')
		"
		:subtitle="
			invalid ? t('auth.inviteInvalidSubtitle') : t('orgs.joinSubtitle')
		"
	>
		<InviteInvalid v-if="invalid" />
		<div v-else-if="info" class="flex flex-col gap-4">
			<p data-testid="invite-summary">
				{{
					t('orgs.joinSummary', {
						org: info.orgName,
						role: t(`orgs.roles.${info.role}`),
					})
				}}
			</p>
			<div class="flex flex-col gap-2">
				<Alert status="info">{{
					info.orgKey ? t('orgs.joinCompare') : t('orgs.joinNoKeys')
				}}</Alert>
				<Fingerprint
					v-if="info.orgKey"
					:public-key="info.orgKey.publicKey"
				/>
			</div>
			<template v-if="!session.user">
				<AuthForm
					:key="mode"
					:kind="mode"
					:org-invitation-id="id"
					:email="info.email"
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
			<template v-else-if="wrong">
				<Alert status="warn" data-testid="invite-wrong">{{
					t('orgs.wrongAccount', { email: session.user.email })
				}}</Alert>
				<Button variant="secondary" @click="signOut">{{
					t('settings.signOut')
				}}</Button>
			</template>
			<template v-else>
				<Alert v-if="error" status="danger">{{ error }}</Alert>
				<Button
					:loading="busy"
					data-testid="invite-join"
					@click="join"
					>{{ t('orgs.join') }}</Button
				>
			</template>
		</div>
	</AuthLayout>
</template>
