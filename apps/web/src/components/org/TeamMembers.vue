<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Badge, Button } from '@wirecore/wirelayer-vue';
	import ListRow from '../ListRow.vue';
	import type { MemberDto } from '@wirevault/client/lib/orgApi';
	import type { TeamMemberDto } from '@wirevault/client/lib/teamApi';
	import Fingerprint from './Fingerprint.vue';

	// Members of one team and, for org managers of a custom team, the org
	// members who can be added. The parent runs the calls.
	defineProps<{
		members: TeamMemberDto[];
		candidates: MemberDto[];
		editable: boolean;
		// Member ids that may be removed; all when unset.
		removable?: string[];
		userId: string;
		busy: boolean;
	}>();
	const emit = defineEmits<{
		add: [memberId: string];
		remove: [memberId: string];
	}>();
	const { t } = useI18n();
</script>

<template>
	<section class="flex flex-col gap-3">
		<h3 class="m-0 font-semibold">{{ t('teams.members') }}</h3>
		<ul class="m-0 flex list-none flex-col gap-2 p-0">
			<ListRow
				v-for="m in members"
				:key="m.memberId"
				:data-testid="`tm-${m.memberId}`"
				:person="m.name || m.email"
				:title="m.name || m.email"
				:subtitle="m.email"
			>
				<template #extra>
					<Fingerprint :public-key="m.key?.publicKey ?? null" />
				</template>
				<Badge
					:variant="m.teamKeyGranted ? 'success' : 'warn'"
					data-testid="tm-status"
					>{{
						t(
							m.teamKeyGranted
								? 'teams.member.ready'
								: 'teams.member.waiting'
						)
					}}</Badge
				>
				<Button
					v-if="
						editable &&
						m.userId !== userId &&
						(!removable || removable.includes(m.memberId))
					"
					variant="secondary"
					size="sm"
					:disabled="busy"
					data-testid="tm-remove"
					@click="emit('remove', m.memberId)"
					>{{ t('orgs.remove') }}</Button
				>
			</ListRow>
		</ul>
		<template v-if="editable && candidates.length">
			<h3 class="m-0 font-semibold">{{ t('teams.addTitle') }}</h3>
			<ul class="m-0 flex list-none flex-col gap-2 p-0">
				<ListRow
					v-for="c in candidates"
					:key="c.memberId"
					:class="!c.key && 'opacity-60'"
					:person="c.name || c.email"
					:title="c.name || c.email"
					:subtitle="
						c.key ? c.email : `${c.email}, ${t('teams.noKey')}`
					"
				>
					<Button
						size="sm"
						:disabled="busy || !c.key"
						:data-testid="`tm-add-${c.memberId}`"
						@click="emit('add', c.memberId)"
						>{{ t('teams.addMember') }}</Button
					>
				</ListRow>
			</ul>
		</template>
	</section>
</template>
