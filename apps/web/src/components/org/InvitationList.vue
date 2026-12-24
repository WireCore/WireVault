<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Mail } from '@lucide/vue';
	import { Alert, Button, CopyButton } from '@wirecore/wirelayer-vue';
	import ListRow from '../ListRow.vue';
	import SettingsCard from '../settings/SettingsCard.vue';
	import { authClient } from '../../lib/authClient';
	import { orgCall } from '@wirevault/client/lib/orgAuth';
	import {
		listInvitations,
		type InvitationDto,
	} from '@wirevault/client/lib/orgApi';
	import { useErrorText } from '@wirevault/ui/errorText';

	// "Offene Einladungen" of the members tab (board Mitglied-einladen).
	// Without SMTP (`mail` false) the link is shown to be sent by hand.
	const props = defineProps<{ orgId: string; mail: boolean }>();
	const { t, locale } = useI18n();
	const errorText = useErrorText();

	const invitations = ref<InvitationDto[]>([]);
	const error = ref('');
	const busy = ref(false);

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

	const reload = () => run(async () => {});
	defineExpose({ reload });
	onMounted(reload);

	const cancel = (id: string) =>
		run(() =>
			orgCall(() =>
				authClient.organization.cancelInvitation({ invitationId: id })
			)
		);

	const line = (i: InvitationDto) =>
		i.status === 'pending' && i.expiresAt
			? t('orgs.invitationExpires', {
					role: t(`orgs.roles.${i.role}`),
					date: new Date(i.expiresAt).toLocaleDateString(
						locale.value
					),
				})
			: `${t(`orgs.roles.${i.role}`)}, ${t(`orgs.invitation.${i.status}`, i.status)}`;
</script>

<template>
	<SettingsCard
		v-if="invitations.length || error"
		:title="t('orgs.invitationsTitle')"
	>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<ul class="m-0 flex list-none flex-col gap-2 p-0">
			<ListRow
				v-for="i in invitations"
				:key="i.id"
				:data-testid="`invitation-${i.email}`"
				:icon="Mail"
				:title="i.email"
				:subtitle="line(i)"
			>
				<template v-if="i.status === 'pending'">
					<Button
						variant="secondary"
						size="sm"
						:disabled="busy"
						data-testid="invitation-cancel"
						@click="cancel(i.id)"
						>{{ t('orgs.cancelInvitation') }}</Button
					>
				</template>
				<template v-if="i.status === 'pending' && !mail" #after>
					<div
						class="flex items-center gap-2 rounded-xl border border-line bg-bg-2 py-1.5 ps-3 pe-1.5"
					>
						<code
							class="min-w-0 flex-1 font-mono text-[13px] [overflow-wrap:anywhere]"
							>{{ i.link }}</code
						>
						<CopyButton
							:value="i.link"
							:label="t('orgs.copyLink')"
						/>
					</div>
				</template>
			</ListRow>
		</ul>
	</SettingsCard>
</template>
