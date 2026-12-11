<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Button } from '@wirecore/wirelayer-vue';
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
	<section class="flex flex-col gap-2">
		<h3 class="font-semibold">{{ t('teams.members') }}</h3>
		<ul class="flex flex-col gap-2">
			<li
				v-for="m in members"
				:key="m.memberId"
				:data-testid="`tm-${m.memberId}`"
				class="flex flex-wrap items-center gap-2"
			>
				<span>{{ m.name || m.email }} ({{ m.email }})</span>
				<Fingerprint :public-key="m.key?.publicKey ?? null" />
				<span data-testid="tm-status">{{
					t(
						m.teamKeyGranted
							? 'teams.member.ready'
							: 'teams.member.waiting'
					)
				}}</span>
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
			</li>
		</ul>
		<template v-if="editable && candidates.length">
			<h3 class="font-semibold">{{ t('vault.share.add') }}</h3>
			<ul class="flex flex-col gap-2">
				<li
					v-for="c in candidates"
					:key="c.memberId"
					:class="[
						'flex flex-wrap items-center gap-2',
						!c.key && 'opacity-60',
					]"
				>
					<span>{{ c.name || c.email }} ({{ c.email }})</span>
					<span v-if="!c.key" class="text-sm">{{
						t('teams.noKey')
					}}</span>
					<Button
						size="sm"
						:disabled="busy || !c.key"
						:data-testid="`tm-add-${c.memberId}`"
						@click="emit('add', c.memberId)"
						>{{ t('teams.addMember') }}</Button
					>
				</li>
			</ul>
		</template>
	</section>
</template>
