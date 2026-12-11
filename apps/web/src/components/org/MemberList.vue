<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		NativeSelect,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import { authClient } from '../../lib/authClient';
	import { orgCall } from '@wirevault/client/lib/orgAuth';
	import type { MemberDto } from '@wirevault/client/lib/orgApi';
	import type { OrgRole } from '@wirevault/client/lib/vaultApi';
	import { useOrgErrorText } from './errorText';
	import Fingerprint from './Fingerprint.vue';

	const props = defineProps<{
		orgId: string;
		role: OrgRole;
		members: MemberDto[];
		userId: string;
		// `wirecloud` mode: roles and memberships are WireCloud's.
		managed?: boolean;
	}>();
	const emit = defineEmits<{ changed: [] }>();
	const { t } = useI18n();
	const errorText = useOrgErrorText();

	const error = ref('');
	const manager = computed(() => props.role !== 'member');
	const roles = computed(() =>
		(props.role === 'owner'
			? ['owner', 'admin', 'member']
			: ['admin', 'member']
		).map((value) => ({ value, label: t(`orgs.roles.${value}`) }))
	);
	// An admin leaves owners alone; nobody edits themselves here (see leave).
	const editable = (m: MemberDto) =>
		manager.value &&
		!props.managed &&
		m.userId !== props.userId &&
		(props.role === 'owner' || m.role !== 'owner');

	// The member's status: no membership key yet, no org key grant yet, ready.
	const status = (m: MemberDto) =>
		!m.key
			? 'waitingKey'
			: m.role !== 'member' && !m.orgKeyGranted
				? 'waitingGrant'
				: 'ready';

	async function run(action: () => Promise<unknown>) {
		error.value = '';
		try {
			await action();
			emit('changed');
		} catch (e) {
			error.value = errorText(e);
			emit('changed');
		}
	}

	const setRole = (m: MemberDto, role: string) =>
		role !== m.role &&
		run(() =>
			orgCall(() =>
				authClient.organization.updateMemberRole({
					memberId: m.memberId,
					role,
					organizationId: props.orgId,
				})
			)
		);

	async function remove(m: MemberDto) {
		const sure = await confirm({
			title: t('orgs.removeTitle'),
			description: t('orgs.removeBody', { name: m.name || m.email }),
			confirmLabel: t('orgs.remove'),
			cancelLabel: t('twoFactor.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		await run(() =>
			orgCall(() =>
				authClient.organization.removeMember({
					memberIdOrEmail: m.memberId,
					organizationId: props.orgId,
				})
			)
		);
	}
</script>

<template>
	<section class="flex flex-col gap-4">
		<Alert v-if="error" status="danger" data-testid="member-error">{{
			error
		}}</Alert>
		<table class="w-full text-left">
			<thead>
				<tr>
					<th>{{ t('orgs.name') }}</th>
					<th>{{ t('orgs.email') }}</th>
					<th>{{ t('orgs.role') }}</th>
					<th>{{ t('orgs.fingerprint') }}</th>
					<th>{{ t('orgs.statusColumn') }}</th>
					<th v-if="manager">{{ t('orgs.recoveryColumn') }}</th>
					<th v-if="manager"></th>
				</tr>
			</thead>
			<tbody>
				<tr
					v-for="m in members"
					:key="m.memberId"
					:data-testid="`member-${m.email}`"
				>
					<td>{{ m.name }}</td>
					<td>{{ m.email }}</td>
					<td>
						<NativeSelect
							v-if="editable(m) && !m.service"
							:model-value="m.role"
							:items="roles"
							:aria-label="t('orgs.role')"
							data-testid="member-role"
							@update:model-value="setRole(m, $event as string)"
						/>
						<template v-else>{{
							t(`orgs.roles.${m.role}`)
						}}</template>
						<span v-if="m.service" data-testid="member-service">{{
							t('orgs.provisioner.badge')
						}}</span>
					</td>
					<td>
						<Fingerprint :public-key="m.key?.publicKey ?? null" />
					</td>
					<td data-testid="member-status">
						{{ t(`orgs.member.${status(m)}`) }}
					</td>
					<td v-if="manager" data-testid="member-recovery">
						{{ m.recovery ? t('orgs.recoverable') : '' }}
					</td>
					<td v-if="manager">
						<Button
							v-if="editable(m)"
							variant="secondary"
							data-testid="member-remove"
							@click="remove(m)"
							>{{ t('orgs.remove') }}</Button
						>
					</td>
				</tr>
			</tbody>
		</table>
	</section>
</template>
