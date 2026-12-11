<script lang="ts" setup>
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, Field, Input } from '@wirecore/wirelayer-vue';
	import { hostPattern, serverOrigin } from '@@/utils/connect';
	import { connect, disconnect, status, type Status } from '@@/utils/session';

	// Connect, connected, disconnect. Unlocking comes with the vault (T6).
	const { t } = useI18n();
	const current = ref<Status | null>(null);
	const address = ref('');
	const error = ref('');
	const busy = ref(false);

	async function refresh() {
		current.value = await status();
		address.value = current.value.server ?? address.value;
	}

	// The permission request must come straight from the click (Firefox),
	// before anything else is awaited.
	function start(input: string) {
		error.value = '';
		const origin = serverOrigin(input);
		if (!origin) {
			error.value = t('invalidServer');
			return;
		}
		busy.value = true;
		void browser.permissions
			.request({ origins: [hostPattern(origin)] })
			.then(async (granted) => {
				if (!granted) error.value = t('permissionDenied');
				// The popup closes when the tab opens.
				else await connect(origin);
			})
			.catch(() => (error.value = t('failed')))
			.finally(() => (busy.value = false));
	}

	async function stop() {
		busy.value = true;
		await disconnect().catch(() => (error.value = t('failed')));
		busy.value = false;
		await refresh();
	}

	const host = (origin: string | null) =>
		origin ? new URL(origin).host : '';

	onMounted(refresh);
</script>

<template>
	<main class="flex w-80 flex-col gap-4 p-4" data-testid="popup">
		<h1 class="text-lg font-semibold">WireVault</h1>
		<Alert v-if="error" status="danger" data-testid="popup-error">{{
			error
		}}</Alert>
		<template v-if="current?.state === 'connected'">
			<p data-testid="connected">
				{{ t('connected', { server: host(current.server) }) }}
			</p>
			<Button
				variant="secondary"
				:loading="busy"
				data-testid="disconnect"
				@click="stop"
				>{{ t('disconnect') }}</Button
			>
		</template>
		<template v-else-if="current?.state === 'expired'">
			<Alert status="warn" data-testid="expired">{{
				t('expired', { server: host(current.server) })
			}}</Alert>
			<Button
				:loading="busy"
				data-testid="reconnect"
				@click="start(current.server ?? '')"
				>{{ t('reconnect') }}</Button
			>
		</template>
		<form
			v-else-if="current"
			class="flex flex-col gap-4"
			data-testid="connect-form"
			@submit.prevent="start(address)"
		>
			<Field :label="t('server')" :helper-text="t('serverHint')">
				<Input
					v-model="address"
					type="url"
					autocomplete="url"
					placeholder="https://vault.example.com"
					required
				/>
			</Field>
			<p class="text-sm">{{ t('connectHint') }}</p>
			<Button type="submit" :loading="busy">{{ t('connect') }}</Button>
		</form>
	</main>
</template>
