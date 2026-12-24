<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, FormatDateTime } from '@wirecore/wirelayer-vue';
	import {
		listAudit,
		type AuditEventDto,
		type MemberDto,
	} from '@wirevault/client/lib/orgApi';
	import SettingsCard from '../settings/SettingsCard.vue';
	import { useErrorText } from '@wirevault/ui/errorText';

	const PAGE = 50;
	const props = defineProps<{ orgId: string; members: MemberDto[] }>();
	const i18n = useI18n();
	const t = i18n.t.bind(i18n);
	const errorText = useErrorText();

	const events = ref<AuditEventDto[]>([]);
	const more = ref(false);
	const open = ref<string | null>(null);
	const error = ref('');
	const busy = ref(false);

	async function load() {
		error.value = '';
		busy.value = true;
		try {
			const last = events.value.at(-1)?.id;
			const page = await listAudit(props.orgId, last, PAGE);
			events.value.push(...page);
			more.value = page.length === PAGE;
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
	onMounted(load);

	const actor = (e: AuditEventDto) =>
		props.members.find((m) => m.userId === e.actorUserId)?.name ??
		e.actorUserId ??
		'–';
	// Dots would be read as nesting in a message key.
	const action = (e: AuditEventDto) => {
		const key = `orgs.audit.${e.action.replaceAll('.', '_')}`;
		return i18n.te(key) ? t(key) : e.action;
	};
</script>

<template>
	<SettingsCard>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<div class="overflow-x-auto">
			<table class="w-full border-collapse text-left">
				<thead>
					<tr class="text-sm text-muted">
						<th class="pb-2 pe-3 font-medium">
							{{ t('orgs.auditTime') }}
						</th>
						<th class="pb-2 pe-3 font-medium">
							{{ t('orgs.auditActor') }}
						</th>
						<th class="pb-2 pe-3 font-medium">
							{{ t('orgs.auditAction') }}
						</th>
						<th class="pb-2 pe-3 font-medium">
							{{ t('orgs.auditTarget') }}
						</th>
						<th class="pb-2"></th>
					</tr>
				</thead>
				<tbody>
					<template v-for="e in events" :key="e.id">
						<tr
							data-testid="audit-row"
							class="border-t border-line align-top"
						>
							<td class="py-2.5 pe-3">
								<FormatDateTime :value="e.createdAt" />
							</td>
							<td class="py-2.5 pe-3 [overflow-wrap:anywhere]">
								{{ actor(e) }}
							</td>
							<td class="py-2.5 pe-3">{{ action(e) }}</td>
							<td class="py-2.5 pe-3 [overflow-wrap:anywhere]">
								{{ e.targetType }} {{ e.targetId }}
							</td>
							<td class="py-2.5 text-end">
								<Button
									variant="secondary"
									size="sm"
									data-testid="audit-details"
									:aria-expanded="open === e.id"
									@click="open = open === e.id ? null : e.id"
									>{{ t('orgs.auditDetails') }}</Button
								>
							</td>
						</tr>
						<tr v-if="open === e.id" data-testid="audit-detail">
							<td colspan="5" class="pb-3">
								<dl
									class="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm"
								>
									<dt class="text-muted">
										{{ t('orgs.auditIp') }}
									</dt>
									<dd class="m-0 [overflow-wrap:anywhere]">
										{{ e.ip ?? '–' }}
									</dd>
									<dt class="text-muted">
										{{ t('orgs.auditUserAgent') }}
									</dt>
									<dd class="m-0 [overflow-wrap:anywhere]">
										{{ e.userAgent ?? '–' }}
									</dd>
								</dl>
							</td>
						</tr>
					</template>
				</tbody>
			</table>
		</div>
		<div v-if="more">
			<Button
				variant="secondary"
				:loading="busy"
				data-testid="audit-more"
				@click="load"
				>{{ t('orgs.auditMore') }}</Button
			>
		</div>
	</SettingsCard>
</template>
