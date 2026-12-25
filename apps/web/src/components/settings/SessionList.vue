<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { MonitorSmartphone } from '@lucide/vue';
	import { Alert, Badge, Button, Spinner } from '@wirecore/wirelayer-vue';
	import {
		describeAgent,
		isCliAgent,
		isDesktopAgent,
		isExtensionAgent,
		isMobileAgent,
		listSessions,
		revokeOtherSessions,
		revokeSession,
		type SessionDto,
	} from '@wirevault/client/lib/sessionApi';
	import { useErrorText } from '@wirevault/ui/errorText';
	import ListRow from '../ListRow.vue';

	const { t } = useI18n();
	const errorText = useErrorText();

	const sessions = ref<SessionDto[]>([]);
	const error = ref('');
	const busy = ref(false);
	// Until the first answer (or error).
	const loading = ref(true);

	async function guarded(action: () => Promise<unknown>) {
		error.value = '';
		busy.value = true;
		try {
			await action();
			sessions.value = await listSessions();
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
			loading.value = false;
		}
	}

	onMounted(() => guarded(async () => {}));

	const revoke = (id: string) => guarded(() => revokeSession(id));
	const device = (item: SessionDto) => {
		const agent = describeAgent(item.userAgent) || t('sessions.unknown');
		if (isExtensionAgent(item.userAgent)) {
			return t('sessions.extension', { device: agent });
		}
		if (isMobileAgent(item.userAgent)) {
			return t('sessions.mobile', { device: agent });
		}
		if (isCliAgent(item.userAgent)) {
			return t('sessions.cli', { device: agent });
		}
		return isDesktopAgent(item.userAgent)
			? t('sessions.desktop', { device: agent })
			: agent;
	};
	const signedIn = (item: SessionDto) =>
		new Date(item.createdAt).toLocaleString();
	// The server refreshes it about once a day, so it can be a day behind.
	const lastActive = (item: SessionDto) =>
		new Date(item.lastActiveAt).toLocaleDateString();
	const revokeOthers = () => guarded(revokeOtherSessions);
</script>

<template>
	<section data-testid="sessions" class="flex flex-col gap-3">
		<header class="flex flex-wrap items-start justify-between gap-3">
			<div class="flex min-w-0 flex-col gap-0.5">
				<h2 class="m-0 text-lg font-semibold tracking-tight">
					{{ t('sessions.title') }}
				</h2>
				<p class="m-0 text-muted">{{ t('sessions.hint') }}</p>
			</div>
			<Button
				variant="outline"
				size="sm"
				:disabled="busy || sessions.length < 2"
				@click="revokeOthers"
				>{{ t('sessions.revokeOthers') }}</Button
			>
		</header>
		<Alert v-if="error" status="danger" data-testid="sessions-error">{{
			error
		}}</Alert>
		<Spinner
			v-if="loading"
			:label="t('sessions.loading')"
			data-testid="sessions-loading"
		/>
		<ul class="m-0 flex list-none flex-col gap-2 p-0" :aria-busy="loading">
			<ListRow
				v-for="item in sessions"
				:key="item.id"
				data-testid="session"
				:icon="MonitorSmartphone"
				:title="device(item)"
				:subtitle="
					[
						item.ipAddress || '-',
						t('sessions.signedIn', { date: signedIn(item) }),
						t('sessions.lastActive', { date: lastActive(item) }),
					].join(' · ')
				"
			>
				<Badge v-if="item.current" variant="success">{{
					t('sessions.current')
				}}</Badge>
				<Button
					v-else
					variant="secondary"
					size="sm"
					:disabled="busy"
					:aria-label="
						t('sessions.revokeNamed', {
							device: device(item),
							date: signedIn(item),
						})
					"
					@click="revoke(item.id)"
					>{{ t('sessions.revoke') }}</Button
				>
			</ListRow>
		</ul>
	</section>
</template>
