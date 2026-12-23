<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, Spinner } from '@wirecore/wirelayer-vue';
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
	// The server knows it only to the day.
	const lastActive = (item: SessionDto) =>
		new Date(item.lastActiveAt).toLocaleDateString();
	const revokeOthers = () => guarded(revokeOtherSessions);
</script>

<template>
	<section data-testid="sessions" class="flex flex-col gap-4">
		<h2 class="text-lg font-semibold">{{ t('sessions.title') }}</h2>
		<p>{{ t('sessions.hint') }}</p>
		<Alert v-if="error" status="danger" data-testid="sessions-error">{{
			error
		}}</Alert>
		<Spinner
			v-if="loading"
			:label="t('sessions.loading')"
			data-testid="sessions-loading"
		/>
		<ul class="flex flex-col gap-2" :aria-busy="loading">
			<li
				v-for="item in sessions"
				:key="item.id"
				data-testid="session"
				class="flex items-center justify-between gap-2"
			>
				<span class="flex flex-col">
					<strong>
						{{ device(item) }}
						<template v-if="item.current">
							({{ t('sessions.current') }})
						</template>
					</strong>
					<span>{{ item.ipAddress || '-' }}</span>
					<span>{{
						t('sessions.signedIn', { date: signedIn(item) })
					}}</span>
					<span>{{
						t('sessions.lastActive', { date: lastActive(item) })
					}}</span>
				</span>
				<Button
					v-if="!item.current"
					variant="secondary"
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
			</li>
		</ul>
		<div>
			<Button
				variant="secondary"
				:disabled="busy || sessions.length < 2"
				@click="revokeOthers"
				>{{ t('sessions.revokeOthers') }}</Button
			>
		</div>
	</section>
</template>
