<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Users } from '@lucide/vue';
	import { Alert, Button, Input } from '@wirecore/wirelayer-vue';
	import ListRow from '../ListRow.vue';
	import SettingsCard from '../settings/SettingsCard.vue';
	import type { MemberDto } from '@wirevault/client/lib/orgApi';
	import { listTeams } from '@wirevault/client/lib/teamApi';
	import type { OrgRole } from '@wirevault/client/lib/vaultApi';
	import { useTeamsStore } from '@wirevault/client/stores/teams';
	import RotationStatus from '../vault/RotationStatus.vue';
	import { useOrgErrorText } from './errorText';
	import TeamView from './TeamView.vue';

	// The teams of an org, visible to every member; owners and admins create
	// them. A team opens below the list.
	const props = defineProps<{
		orgId: string;
		role: OrgRole;
		members: MemberDto[];
		userId: string;
		// An org from WireCloud: it creates and names the teams.
		managed?: boolean;
	}>();
	const { t } = useI18n();
	const errorText = useOrgErrorText();
	const store = useTeamsStore();

	const manager = computed(() => props.role !== 'member');
	const list = computed(() => store.teams(props.orgId));
	const selected = computed(() =>
		list.value.find((x) => x.id === open.value)
	);
	const open = ref<string | null>(null);
	const name = ref('');
	const error = ref('');
	const busy = ref(false);
	// Managed org, owners and admins: teams whose key exists but no active
	// member holds. Nobody here can set a new one (409 T-KE): only a hint,
	// asked for again with each sync (a new team list).
	const unheld = ref<string[]>([]);
	// Answers can arrive out of order: only the newest request counts.
	let asked = 0;

	watch(
		list,
		async () => {
			if (!manager.value || !props.managed) return;
			const mine = ++asked;
			try {
				const teams = await listTeams(props.orgId);
				if (mine !== asked) return;
				unheld.value = teams
					.filter((x) => x.keyHeldByActive === false)
					.map((x) => x.id);
			} catch {
				// Only a hint: without the list it stays away.
			}
		},
		{ immediate: true }
	);

	// Only managers of a custom team change its members.
	const label = (team: { kind: string }) =>
		manager.value && team.kind === 'custom'
			? t('teams.manage')
			: t('teams.view');

	async function create() {
		busy.value = true;
		error.value = '';
		try {
			open.value = await store.createTeam(props.orgId, name.value.trim());
			name.value = '';
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<section class="flex flex-col gap-4">
		<Alert v-if="error" status="danger" data-testid="team-error">{{
			error
		}}</Alert>
		<SettingsCard v-if="manager && !managed">
			<form
				class="flex flex-wrap items-end gap-2"
				data-testid="team-create-form"
				@submit.prevent="create"
			>
				<label class="flex min-w-0 flex-1 basis-56 flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('teams.name')
					}}</span>
					<Input
						v-model="name"
						required
						data-testid="team-create-name"
					/>
				</label>
				<Button
					type="submit"
					:disabled="busy || !name.trim()"
					data-testid="team-create"
					>{{ t('teams.create') }}</Button
				>
			</form>
		</SettingsCard>
		<p v-if="!list.length" class="m-0 text-muted">{{ t('teams.empty') }}</p>
		<ul class="m-0 flex list-none flex-col gap-2 p-0">
			<ListRow
				v-for="team in list"
				:key="team.id"
				:data-testid="`team-${team.id}`"
				:icon="Users"
				:title="team.kind === 'all' ? t('teams.allMembers') : team.name"
			>
				<template #extra>
					<span
						class="text-[13px] text-muted"
						data-testid="team-status"
						>{{
							team.isMember || team.kind === 'all'
								? t(`teams.status.${team.status}`)
								: t('teams.notMember')
						}}</span
					>
					<span
						v-if="unheld.includes(team.id)"
						class="text-[13px] text-warn"
						data-testid="team-unheld"
						>{{ t('wirecloud.teamKeyUnheld') }}</span
					>
				</template>
				<RotationStatus
					:id="team.id"
					kind="team"
					:stale="!!team.key?.stale"
				/>
				<Button
					variant="secondary"
					size="sm"
					:aria-label="`${label(team)}: ${team.kind === 'all' ? t('teams.allMembers') : team.name}`"
					:data-testid="`team-open-${team.id}`"
					@click="open = team.id"
					>{{ label(team) }}</Button
				>
			</ListRow>
		</ul>
		<TeamView
			v-if="selected"
			:key="selected.id"
			:team="selected"
			:manager="manager"
			:members="members"
			:user-id="userId"
			@close="open = null"
		/>
	</section>
</template>
