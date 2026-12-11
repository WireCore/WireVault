<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, FormatDateTime } from '@wirecore/wirelayer-vue';
	import {
		listAudit,
		type AuditEventDto,
		type MemberDto,
	} from '@wirevault/client/lib/orgApi';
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
	<section class="flex flex-col gap-4">
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<table class="w-full text-left">
			<thead>
				<tr>
					<th>{{ t('orgs.auditTime') }}</th>
					<th>{{ t('orgs.auditActor') }}</th>
					<th>{{ t('orgs.auditAction') }}</th>
					<th>{{ t('orgs.auditTarget') }}</th>
					<th></th>
				</tr>
			</thead>
			<tbody>
				<template v-for="e in events" :key="e.id">
					<tr data-testid="audit-row">
						<td><FormatDateTime :value="e.createdAt" /></td>
						<td>{{ actor(e) }}</td>
						<td>{{ action(e) }}</td>
						<td>{{ e.targetType }} {{ e.targetId }}</td>
						<td>
							<Button
								variant="secondary"
								data-testid="audit-details"
								:aria-expanded="open === e.id"
								@click="open = open === e.id ? null : e.id"
								>{{ t('orgs.auditDetails') }}</Button
							>
						</td>
					</tr>
					<tr v-if="open === e.id" data-testid="audit-detail">
						<td colspan="5">
							<dl>
								<dt>{{ t('orgs.auditIp') }}</dt>
								<dd>{{ e.ip ?? '–' }}</dd>
								<dt>{{ t('orgs.auditUserAgent') }}</dt>
								<dd>{{ e.userAgent ?? '–' }}</dd>
							</dl>
						</td>
					</tr>
				</template>
			</tbody>
		</table>
		<Button
			v-if="more"
			variant="secondary"
			:loading="busy"
			data-testid="audit-more"
			@click="load"
			>{{ t('orgs.auditMore') }}</Button
		>
	</section>
</template>
