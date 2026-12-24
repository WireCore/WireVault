<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Avatar,
		Badge,
		Button,
		NativeSelect,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import { authClient } from '../../lib/authClient';
	import { orgCall } from '@wirevault/client/lib/orgAuth';
	import type { MemberDto } from '@wirevault/client/lib/orgApi';
	import type { OrgRole } from '@wirevault/client/lib/vaultApi';
	import { useOrgErrorText } from './errorText';
	import SettingsCard from '../settings/SettingsCard.vue';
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
	<SettingsCard>
		<Alert v-if="error" status="danger" data-testid="member-error">{{
			error
		}}</Alert>
		<div class="overflow-x-auto">
			<table class="w-full border-collapse text-left">
				<thead>
					<tr class="text-sm text-muted">
						<th class="pb-2 pe-3 font-medium">
							{{ t('orgs.memberColumn') }}
						</th>
						<th class="pb-2 pe-3 font-medium">
							{{ t('orgs.role') }}
						</th>
						<th class="pb-2 pe-3 font-medium">
							{{ t('orgs.fingerprint') }}
						</th>
						<th class="pb-2 pe-3 font-medium">
							{{ t('orgs.statusColumn') }}
						</th>
						<th v-if="manager" class="pb-2 pe-3 font-medium">
							{{ t('orgs.recoveryColumn') }}
						</th>
						<th v-if="manager" class="pb-2"></th>
					</tr>
				</thead>
				<tbody>
					<tr
						v-for="m in members"
						:key="m.memberId"
						:data-testid="`member-${m.email}`"
						class="border-t border-line align-top"
					>
						<td class="min-w-52 py-2.5 pe-3">
							<div class="flex items-center gap-3">
								<Avatar :name="m.name || m.email" />
								<div class="flex min-w-0 flex-col">
									<span
										class="font-semibold [overflow-wrap:anywhere]"
										>{{ m.name }}</span
									>
									<span
										class="text-[13px] text-muted [overflow-wrap:anywhere]"
										>{{ m.email }}</span
									>
								</div>
							</div>
						</td>
						<td class="py-2.5 pe-3">
							<NativeSelect
								v-if="editable(m) && !m.service"
								:model-value="m.role"
								:items="roles"
								:aria-label="t('orgs.role')"
								data-testid="member-role"
								@update:model-value="
									setRole(m, $event as string)
								"
							/>
							<template v-else>{{
								t(`orgs.roles.${m.role}`)
							}}</template>
							<Badge
								v-if="m.service"
								class="ms-1"
								data-testid="member-service"
								>{{ t('orgs.provisioner.badge') }}</Badge
							>
						</td>
						<td class="max-w-[16rem] min-w-44 py-2.5 pe-3">
							<Fingerprint
								:public-key="m.key?.publicKey ?? null"
							/>
						</td>
						<td class="py-2.5 pe-3" data-testid="member-status">
							{{ t(`orgs.member.${status(m)}`) }}
						</td>
						<td
							v-if="manager"
							class="py-2.5 pe-3"
							data-testid="member-recovery"
						>
							{{ m.recovery ? t('orgs.recoverable') : '' }}
						</td>
						<td v-if="manager" class="py-2.5 text-end">
							<Button
								v-if="editable(m)"
								variant="secondary"
								size="sm"
								data-testid="member-remove"
								@click="remove(m)"
								>{{ t('orgs.remove') }}</Button
							>
						</td>
					</tr>
				</tbody>
			</table>
		</div>
	</SettingsCard>
</template>
