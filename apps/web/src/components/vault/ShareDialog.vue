<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Bot, Trash2, Users } from '@lucide/vue';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		IconButton,
		NativeSelect,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import { listMembers, type MemberDto } from '@wirevault/client/lib/orgApi';
	import {
		listGrants,
		revokeGrant,
		updateGrant,
		type GrantDto,
		type VaultRole,
	} from '@wirevault/client/lib/vaultApi';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useTeamsStore } from '@wirevault/client/stores/teams';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import ListRow from '../ListRow.vue';
	import { useOrgErrorText } from '../org/errorText';
	import Fingerprint from '../org/Fingerprint.vue';

	// The grants of an org vault; only for `manage`, the server checks it again.
	const props = defineProps<{ vaultId: string }>();
	const open = defineModel<boolean>('open', { required: true });
	const { t } = useI18n();
	const errorText = useOrgErrorText();
	const items = useItemsStore();
	const proven = <T,>(action: () => Promise<T>) =>
		useVaultStore().withProof(action);

	const grants = ref<GrantDto[]>([]);
	const members = ref<MemberDto[]>([]);
	const role = ref<VaultRole>('read');
	const error = ref('');
	const busy = ref(false);
	const orgId = computed(
		() => items.vaults.find((v) => v.id === props.vaultId)?.orgId
	);
	const org = computed(() =>
		useOrgsStore().orgs.find((o) => o.id === orgId.value)
	);
	const adminsSee = computed(() => org.value?.policy.adminsSeeAllVaults);
	const vaultName = computed(
		() => items.vaults.find((v) => v.id === props.vaultId)?.name ?? ''
	);
	const roles = (['read', 'write', 'manage'] as const).map((value) => ({
		value,
		label: t(`vault.roles.${value}`),
	}));
	type MemberGrant = Extract<GrantDto, { granteeType: 'member' }>;
	// Automation accounts read only: their own group, role fixed at `read`.
	const service = (memberId: string) =>
		members.value.find((m) => m.memberId === memberId)?.serviceKind ===
		'automation';
	const allMemberGrants = computed(() =>
		grants.value.filter((g): g is MemberGrant => g.granteeType === 'member')
	);
	const memberGrants = computed(() =>
		allMemberGrants.value.filter((g) => !service(g.memberId))
	);
	const serviceGrants = computed(() =>
		allMemberGrants.value.filter((g) => service(g.memberId))
	);
	type TeamGrant = Extract<GrantDto, { granteeType: 'team' }>;
	const teamGrants = computed(() =>
		grants.value.filter((g): g is TeamGrant => g.granteeType === 'team')
	);
	// Only teams with a key can be given access.
	const teamCandidates = computed(() => {
		const have = new Set(teamGrants.value.map((g) => g.teamId));
		return useTeamsStore()
			.teams(orgId.value ?? '')
			.filter((x) => x.key && !have.has(x.id));
	});
	const ownMemberId = computed(
		() =>
			members.value.find((m) => m.userId === useSessionStore().user?.id)
				?.memberId
	);
	// Everyone who has no access yet, except yourself.
	const allCandidates = computed(() => {
		const have = new Set(allMemberGrants.value.map((g) => g.memberId));
		const me = useSessionStore().user?.id;
		return members.value.filter(
			(m) => !have.has(m.memberId) && m.userId !== me
		);
	});
	const candidates = computed(() =>
		allCandidates.value.filter((m) => !service(m.memberId))
	);
	const serviceCandidates = computed(() =>
		allCandidates.value.filter((m) => service(m.memberId))
	);

	// Runs a change and reads the list again, also after a failure: the
	// answers of the grant routes carry no list.
	async function run(action: () => Promise<unknown>) {
		busy.value = true;
		error.value = '';
		try {
			await action();
		} catch (e) {
			error.value = errorText(e);
		}
		try {
			if (orgId.value) {
				const id = props.vaultId;
				[grants.value, members.value] = await Promise.all([
					proven(() => listGrants(id)),
					proven(() => listMembers(orgId.value!)),
				]);
			}
		} catch (e) {
			error.value ||= errorText(e);
		} finally {
			busy.value = false;
		}
	}

	watch(
		open,
		(now) => {
			if (!now) return;
			role.value = 'read';
			void run(async () => {});
		},
		{ immediate: true }
	);

	const add = (memberId: string, as: VaultRole = role.value) =>
		run(() => items.grant(props.vaultId, memberId, as));
	const addTeam = (teamId: string) =>
		run(() => items.grantTeam(props.vaultId, teamId, role.value));
	// Lowering or removing your own grant may lock you out of the vault.
	const sure = async (g: MemberGrant | TeamGrant, body: string) =>
		!('memberId' in g) ||
		g.memberId !== ownMemberId.value ||
		(await confirm({
			title: t('vault.share.selfTitle'),
			description: t(body),
			confirmLabel: t('organize.deleteConfirm'),
			cancelLabel: t('organize.cancel'),
			status: 'danger',
		}));
	const change = async (g: MemberGrant | TeamGrant, next: string) =>
		next !== g.role &&
		(await sure(g, 'vault.share.selfLower')) &&
		run(() =>
			proven(() => updateGrant(props.vaultId, g.id, next as VaultRole))
		);
	// Then a sync: the vault key is stale now, and the rotation starts there.
	const remove = async (g: MemberGrant | TeamGrant) =>
		(await sure(g, 'vault.share.selfRemove')) &&
		run(async () => {
			await proven(() => revokeGrant(props.vaultId, g.id));
			// Removed: a failed sync is its own message, not a failed removal.
			await items.load().catch((cause: unknown) => {
				throw new Error('REVOKE_SYNC_FAILED', { cause });
			});
		});
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent
			:title="t('vault.share.title', { name: vaultName })"
			size="lg"
		>
			<div class="flex flex-col gap-5">
				<Alert v-if="error" status="danger" data-testid="share-error">{{
					error
				}}</Alert>
				<section class="flex flex-col gap-2">
					<div class="flex flex-wrap items-end justify-between gap-2">
						<h3 class="m-0 text-sm font-semibold">
							{{ t('vault.share.add') }}
						</h3>
						<label class="flex items-center gap-2">
							<span class="text-[13px] font-medium">{{
								t('orgs.role')
							}}</span>
							<NativeSelect
								v-model="role"
								:items="roles"
								data-testid="share-role"
							/>
						</label>
					</div>
					<ul class="m-0 flex list-none flex-col gap-2 p-0">
						<ListRow
							v-for="m in candidates"
							:key="m.memberId"
							:data-testid="`candidate-${m.memberId}`"
							:class="!m.key && 'opacity-60'"
							:person="m.name || m.email"
							:title="m.name || m.email"
							:subtitle="
								m.key
									? m.name && m.name !== m.email
										? m.email
										: undefined
									: t('vault.share.noKey')
							"
						>
							<template #extra
								><Fingerprint
									class="font-mono text-xs text-muted [overflow-wrap:anywhere]"
									:public-key="m.key?.publicKey ?? null"
							/></template>
							<Button
								size="sm"
								:disabled="busy || !m.key"
								@click="add(m.memberId)"
								>{{ t('vault.share.addButton') }}</Button
							>
						</ListRow>
						<ListRow
							v-for="x in teamCandidates"
							:key="x.id"
							:data-testid="`team-candidate-${x.id}`"
							:icon="Users"
							:title="
								x.kind === 'all'
									? t('teams.allMembers')
									: x.name
							"
							:subtitle="t('vault.share.team')"
						>
							<Button
								size="sm"
								:disabled="busy"
								@click="addTeam(x.id)"
								>{{ t('vault.share.addButton') }}</Button
							>
						</ListRow>
						<ListRow
							v-for="m in serviceCandidates"
							:key="m.memberId"
							:data-testid="`candidate-${m.memberId}`"
							:icon="Bot"
							:title="m.name"
							:subtitle="t('vault.share.serviceLine')"
						>
							<NativeSelect
								model-value="read"
								:items="roles"
								disabled
								:aria-label="t('orgs.role')"
								data-testid="service-role"
							/>
							<Button
								size="sm"
								:disabled="busy || !m.key"
								@click="add(m.memberId, 'read')"
								>{{ t('vault.share.addButton') }}</Button
							>
						</ListRow>
					</ul>
				</section>
				<section class="flex flex-col gap-2">
					<h3 class="m-0 text-sm font-semibold">
						{{ t('vault.share.access') }}
					</h3>
					<p
						v-if="!allMemberGrants.length && !teamGrants.length"
						class="m-0 text-muted"
					>
						{{ t('vault.share.none') }}
					</p>
					<ul class="m-0 flex list-none flex-col gap-2 p-0">
						<ListRow
							v-for="g in teamGrants"
							:key="g.id"
							:data-testid="`grant-team-${g.teamId}`"
							:icon="Users"
							:title="g.teamName"
							:subtitle="t('vault.share.team')"
						>
							<NativeSelect
								:model-value="g.role"
								:items="roles"
								:disabled="busy"
								:aria-label="
									t('vault.share.roleOf', {
										name: g.teamName,
									})
								"
								data-testid="grant-role"
								@update:model-value="
									change(g, $event as string)
								"
							/>
							<IconButton
								variant="text"
								:icon="Trash2"
								:label="
									t('itemShare.revokeFor', {
										name: g.teamName,
									})
								"
								:disabled="busy"
								data-testid="grant-remove"
								@click="remove(g)"
							/>
						</ListRow>
						<ListRow
							v-for="g in memberGrants"
							:key="g.id"
							:data-testid="`grant-${g.memberId}`"
							:person="g.name || g.email"
							:title="
								g.memberId === ownMemberId
									? t('vault.share.you', {
											name: g.name || g.email,
										})
									: g.name || g.email
							"
							:subtitle="
								g.name && g.name !== g.email
									? g.email
									: undefined
							"
						>
							<NativeSelect
								:model-value="g.role"
								:items="roles"
								:disabled="busy"
								:aria-label="
									t('vault.share.roleOf', {
										name: g.name || g.email,
									})
								"
								data-testid="grant-role"
								@update:model-value="
									change(g, $event as string)
								"
							/>
							<IconButton
								variant="text"
								:icon="Trash2"
								:label="
									t('itemShare.revokeFor', {
										name: g.name || g.email,
									})
								"
								:disabled="busy"
								data-testid="grant-remove"
								@click="remove(g)"
							/>
						</ListRow>
						<ListRow
							v-for="g in serviceGrants"
							:key="g.id"
							:data-testid="`grant-${g.memberId}`"
							:icon="Bot"
							:title="g.name"
							:subtitle="t('vault.share.serviceLine')"
						>
							<NativeSelect
								model-value="read"
								:items="roles"
								disabled
								:aria-label="
									t('vault.share.roleOf', { name: g.name })
								"
								data-testid="grant-role"
							/>
							<IconButton
								variant="text"
								:icon="Trash2"
								:label="
									t('itemShare.revokeFor', { name: g.name })
								"
								:disabled="busy"
								data-testid="grant-remove"
								@click="remove(g)"
							/>
						</ListRow>
					</ul>
				</section>
				<Alert
					v-if="adminsSee"
					status="info"
					:title="t('vault.share.adminsSee')"
					data-testid="share-admins"
					>{{
						t('vault.share.adminsSeeBody', { org: org?.name ?? '' })
					}}</Alert
				>
			</div>
			<template #footer>
				<Button @click="open = false">{{
					t('vault.share.done')
				}}</Button>
			</template>
		</DialogContent>
	</Dialog>
</template>
