<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		Input,
		NativeSelect,
	} from '@wirecore/wirelayer-vue';
	import { authClient } from '../../lib/authClient';
	import { orgCall } from '@wirevault/client/lib/orgAuth';
	import { useErrorText } from '@wirevault/ui/errorText';

	// The board's dialog "Mitglied einladen". Without SMTP (`mail` false)
	// nobody gets a mail: the link is in the list of open invitations.
	const open = defineModel<boolean>('open', { required: true });
	const props = defineProps<{ orgId: string; mail: boolean }>();
	const emit = defineEmits<{ invited: [] }>();
	const { t } = useI18n();
	const errorText = useErrorText();

	const email = ref('');
	const role = ref('member');
	const error = ref('');
	const busy = ref(false);
	const roles = computed(() =>
		['member', 'admin'].map((value) => ({
			value,
			label: t(`orgs.roles.${value}`),
		}))
	);

	async function invite() {
		error.value = '';
		busy.value = true;
		try {
			await orgCall(() =>
				authClient.organization.inviteMember({
					email: email.value.trim(),
					role: role.value as 'member' | 'admin',
					organizationId: props.orgId,
				})
			);
			email.value = '';
			open.value = false;
			emit('invited');
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent :title="t('orgs.inviteTitle')">
			<form
				id="invite-form"
				class="flex flex-col gap-3"
				@submit.prevent="invite"
			>
				<label class="flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('orgs.email')
					}}</span>
					<Input
						v-model="email"
						type="email"
						data-testid="invite-email"
						required
					/>
				</label>
				<label class="flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('orgs.role')
					}}</span>
					<NativeSelect
						v-model="role"
						:items="roles"
						data-testid="invite-role"
					/>
				</label>
				<p class="m-0 text-muted">
					{{
						role === 'admin'
							? t('orgs.roleHintAdmin')
							: t('orgs.roleHintMember')
					}}
				</p>
				<Alert v-if="!mail" status="info">{{
					t('orgs.inviteNoMail')
				}}</Alert>
				<Alert v-if="error" status="danger">{{ error }}</Alert>
			</form>
			<template #footer>
				<Button variant="outline" @click="open = false">{{
					t('orgs.cancel')
				}}</Button>
				<Button
					type="submit"
					form="invite-form"
					:loading="busy"
					data-testid="invite-submit"
					>{{ t('orgs.inviteSend') }}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
