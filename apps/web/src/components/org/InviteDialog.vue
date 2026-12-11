<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		CopyButton,
		Input,
		NativeSelect,
	} from '@wirecore/wirelayer-vue';
	import { authClient } from '../../lib/authClient';
	import { orgCall } from '@wirevault/client/lib/orgAuth';
	import {
		listInvitations,
		type InvitationDto,
	} from '@wirevault/client/lib/orgApi';
	import { useErrorText } from '@wirevault/ui/errorText';

	// Inline form and the list of invitations (not an overlay).
	// Without SMTP (`mail` false) nobody gets a mail: the link is shown here.
	const props = defineProps<{ orgId: string; mail: boolean }>();
	const { t } = useI18n();
	const errorText = useErrorText();

	const email = ref('');
	const role = ref('member');
	const invitations = ref<InvitationDto[]>([]);
	const error = ref('');
	const busy = ref(false);
	const roles = computed(() =>
		['member', 'admin'].map((value) => ({
			value,
			label: t(`orgs.roles.${value}`),
		}))
	);

	async function run(action: () => Promise<unknown>) {
		error.value = '';
		busy.value = true;
		try {
			await action();
			invitations.value = await listInvitations(props.orgId);
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}

	const load = () => run(async () => {});
	onMounted(load);

	const invite = () =>
		run(async () => {
			await orgCall(() =>
				authClient.organization.inviteMember({
					email: email.value.trim(),
					role: role.value as 'member' | 'admin',
					organizationId: props.orgId,
				})
			);
			email.value = '';
		});

	const cancel = (id: string) =>
		run(() =>
			orgCall(() =>
				authClient.organization.cancelInvitation({ invitationId: id })
			)
		);
</script>

<template>
	<section class="flex flex-col gap-4">
		<form class="flex flex-wrap items-end gap-2" @submit.prevent="invite">
			<label class="flex flex-col gap-1">
				<span class="text-sm font-medium">{{ t('orgs.email') }}</span>
				<Input
					v-model="email"
					type="email"
					data-testid="invite-email"
					required
				/>
			</label>
			<label class="flex flex-col gap-1">
				<span class="text-sm font-medium">{{ t('orgs.role') }}</span>
				<NativeSelect
					v-model="role"
					:items="roles"
					data-testid="invite-role"
				/>
			</label>
			<Button type="submit" :loading="busy" data-testid="invite-submit">{{
				t('orgs.invite')
			}}</Button>
		</form>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<Alert v-if="!mail" status="info">{{ t('orgs.inviteNoMail') }}</Alert>
		<ul class="flex flex-col gap-2">
			<li
				v-for="i in invitations"
				:key="i.id"
				:data-testid="`invitation-${i.email}`"
				class="flex flex-wrap items-center gap-2"
			>
				<span
					>{{ i.email }}, {{ t(`orgs.roles.${i.role}`) }},
					{{ t(`orgs.invitation.${i.status}`, i.status) }}</span
				>
				<template v-if="i.status === 'pending'">
					<CopyButton v-if="!mail" :value="i.link" show-value />
					<Button
						variant="secondary"
						data-testid="invitation-cancel"
						@click="cancel(i.id)"
						>{{ t('orgs.cancelInvitation') }}</Button
					>
				</template>
			</li>
		</ul>
	</section>
</template>
