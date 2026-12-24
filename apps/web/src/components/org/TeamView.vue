<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		Input,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import type { MemberDto } from '@wirevault/client/lib/orgApi';
	import {
		listTeamMembers,
		type TeamMemberDto,
	} from '@wirevault/client/lib/teamApi';
	import {
		useTeamsStore,
		type TeamInfo,
	} from '@wirevault/client/stores/teams';
	import { useOrgErrorText } from './errorText';
	import TeamMembers from './TeamMembers.vue';

	// One team: members, and for org managers rename, delete, add and remove.
	// Any member may leave a custom team. The all-members team is read-only.
	// A team from WireCloud (`managed`) too, except for the provisioner.
	const props = defineProps<{
		team: TeamInfo;
		manager: boolean;
		members: MemberDto[];
		userId: string;
	}>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const errorText = useOrgErrorText();
	const teams = useTeamsStore();

	const list = ref<TeamMemberDto[]>([]);
	const name = ref(props.team.name);
	const error = ref('');
	const busy = ref(false);
	const custom = computed(() => props.team.kind === 'custom');
	const own = computed(() => custom.value && !props.team.managed);
	const services = computed(() =>
		props.members.filter((m) => m.service).map((m) => m.memberId)
	);
	const candidates = computed(() => {
		const have = new Set(list.value.map((m) => m.memberId));
		// Automation accounts join no team (403 SA-RO).
		return props.members.filter(
			(m) =>
				!have.has(m.memberId) &&
				m.serviceKind !== 'automation' &&
				(!props.team.managed || m.service)
		);
	});

	async function load() {
		try {
			list.value = await listTeamMembers(props.team.id);
		} catch (e) {
			error.value ||= errorText(e);
		}
	}
	onMounted(load);

	// Runs a change, then reads the members again, also after a failure.
	async function run(action: () => Promise<unknown>, closes = false) {
		busy.value = true;
		error.value = '';
		try {
			await action();
			if (closes) return emit('close');
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
		await load();
	}

	const sure = (title: string, body: string, label: string) =>
		confirm({
			title: t(title),
			description: t(body),
			confirmLabel: t(label),
			cancelLabel: t('twoFactor.cancel'),
			status: 'danger',
		});
	const rename = () =>
		run(() => teams.renameTeam(props.team.id, name.value.trim()));
	const remove = async () =>
		(await sure('teams.deleteTitle', 'teams.deleteBody', 'teams.delete')) &&
		run(() => teams.deleteTeam(props.team.id), true);
	const leave = async () =>
		(await sure('teams.leaveTitle', 'teams.leaveBody', 'teams.leave')) &&
		run(() => teams.leave(props.team.id), true);
</script>

<template>
	<Dialog :open="true" @update:open="$event || emit('close')">
		<DialogContent
			:title="team.kind === 'all' ? t('teams.allMembers') : team.name"
			hide-title
			size="lg"
		>
			<div class="flex flex-col gap-4">
				<h2
					class="m-0 text-lg font-semibold tracking-tight [overflow-wrap:anywhere]"
					data-testid="team-name"
				>
					{{
						team.kind === 'all' ? t('teams.allMembers') : team.name
					}}
				</h2>
				<Alert v-if="error" status="danger" data-testid="team-error">{{
					error
				}}</Alert>
				<Alert
					v-if="!custom"
					status="info"
					data-testid="team-all-note"
					>{{ t('teams.allNote') }}</Alert
				>
				<form
					v-if="manager && own"
					class="flex flex-wrap items-end gap-2"
					data-testid="team-rename-form"
					@submit.prevent="rename"
				>
					<label class="flex min-w-0 flex-1 flex-col gap-1">
						<span class="text-sm font-medium">{{
							t('teams.name')
						}}</span>
						<Input
							v-model="name"
							required
							data-testid="team-rename-name"
						/>
					</label>
					<Button
						type="submit"
						variant="secondary"
						:disabled="busy || !name.trim()"
						data-testid="team-rename"
						>{{ t('teams.rename') }}</Button
					>
				</form>
				<TeamMembers
					:members="list"
					:candidates="candidates"
					:editable="manager && custom"
					:removable="team.managed ? services : undefined"
					:user-id="userId"
					:busy="busy"
					@add="(id) => run(() => teams.addMember(team.id, id))"
					@remove="(id) => run(() => teams.removeMember(team.id, id))"
				/>
			</div>
			<template #footer>
				<Button
					v-if="manager && own"
					type="button"
					variant="outline"
					color="danger"
					class="me-auto"
					:disabled="busy"
					data-testid="team-delete"
					@click="remove"
					>{{ t('teams.delete') }}</Button
				>
				<Button
					v-if="own && team.isMember"
					type="button"
					variant="outline"
					:disabled="busy"
					data-testid="team-leave"
					@click="leave"
					>{{ t('teams.leave') }}</Button
				>
				<Button @click="emit('close')">{{ t('teams.close') }}</Button>
			</template>
		</DialogContent>
	</Dialog>
</template>
