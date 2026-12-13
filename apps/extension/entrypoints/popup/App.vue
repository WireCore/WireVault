<script lang="ts" setup>
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, Field, Input } from '@wirecore/wirelayer-vue';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { touch } from '@@/utils/autoLock';
	import { hostPattern, serverOrigin } from '@@/utils/connect';
	import { isOffline } from '@@/utils/offline';
	import {
		connect,
		connection,
		disconnect,
		status,
		type Status,
	} from '@@/utils/session';
	import { available } from '@@/utils/desktop';
	import { restore, unlock } from '@@/utils/vault';
	import SiteAccess from './SiteAccess.vue';
	import VaultView from './VaultView.vue';

	// Connect, unlock, then the vault.
	const i18n = useI18n();
	const { t } = i18n;
	const errorText = useErrorText();
	const vault = useVaultStore();
	const items = useItemsStore();
	const current = ref<Status | null>(null);
	const address = ref('');
	const password = ref('');
	const error = ref('');
	const busy = ref(false);
	const offline = ref(false);
	// Paired and the desktop app answers: "Mit Desktop-App entsperren".
	const desktop = ref(false);

	// Syncs (at most every 30 s, utils/offline.ts) and decrypts here; the
	// writes that follow a sync are the background's (it syncs on unlock).
	async function load() {
		await items.load({ afterSync: false });
		offline.value = isOffline();
	}

	// A 401: the session ended meanwhile (status() forgets it), so the popup
	// offers to connect again instead of the error.
	async function failed(e: unknown, text: string) {
		if ((e as { status?: number }).status === 401) {
			current.value = await status();
			if (current.value.state !== 'connected') return;
		}
		error.value = text;
	}

	async function refresh() {
		current.value = await status();
		address.value = current.value.server ?? address.value;
		if (current.value.state !== 'connected') return;
		void connection
			.getValue()
			.then((c) => (c ? available(c) : false))
			.then((ready) => (desktop.value = ready));
		try {
			if (await restore()) {
				await touch();
				await load();
			}
		} catch (e) {
			await failed(e, errorText(e));
		}
	}

	async function submit() {
		error.value = '';
		busy.value = true;
		try {
			await unlock(password.value);
			password.value = '';
			await load();
		} catch (e) {
			await failed(
				e,
				(e as Error).message === 'DECRYPT_FAILED'
					? t('wrongPassword')
					: errorText(e)
			);
		} finally {
			busy.value = false;
		}
	}

	async function submitDesktop() {
		error.value = '';
		busy.value = true;
		try {
			// In the background: the app's dialog closes this popup. Opened
			// again, it finds the vault unlocked.
			const answer = await browser.runtime.sendMessage<
				{ type: string },
				{ ok?: true; error?: string } | undefined
			>({ type: 'wirevault:desktop-unlock' });
			if (!answer?.ok) throw new Error(answer?.error ?? 'failed');
			await restore();
			await load();
		} catch (e) {
			const code = (e as Error).message;
			await failed(
				e,
				i18n.te(`desktop.errors.${code}`)
					? t(`desktop.errors.${code}`)
					: t('desktop.errors.failed')
			);
		} finally {
			busy.value = false;
		}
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
			<SiteAccess />
			<VaultView
				v-if="vault.status === 'unlocked'"
				:server="current.server ?? ''"
				:offline="offline"
			/>
			<template v-else>
				<p data-testid="connected">
					{{ t('connected', { server: host(current.server) }) }}
				</p>
				<form
					class="flex flex-col gap-4"
					data-testid="unlock-form"
					@submit.prevent="submit"
				>
					<Field :label="t('masterPassword')">
						<Input
							v-model="password"
							type="password"
							autocomplete="current-password"
							required
						/>
					</Field>
					<Button type="submit" :loading="busy">{{
						t('unlock')
					}}</Button>
				</form>
				<Button
					v-if="desktop"
					variant="secondary"
					:loading="busy"
					data-testid="unlock-desktop"
					@click="submitDesktop"
					>{{ t('desktop.unlock') }}</Button
				>
				<Button
					variant="secondary"
					:loading="busy"
					data-testid="disconnect"
					@click="stop"
					>{{ t('disconnect') }}</Button
				>
			</template>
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
