<script lang="ts" setup>
	import { computed, onMounted, onUnmounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import {
		askPermission,
		paired,
		pairingState,
		unpair,
		type PairState,
	} from '@@/utils/desktop';
	import { connection } from '@@/utils/session';

	// "Mit der Desktop-App koppeln": once per account; then the popup can
	// unlock through the app. The pairing runs in the background (the app's
	// dialog closes this popup); this shows its state.
	const i18n = useI18n();
	const { t } = i18n;
	const linked = ref(false);
	const state = ref<PairState | null>(null);
	const error = ref('');
	const busy = computed(
		() => state.value?.phase === 'running' || state.value?.phase === 'code'
	);
	const code = computed(() =>
		state.value?.phase === 'code' ? state.value.code : ''
	);

	const text = (code: string) => {
		const key = `desktop.errors.${code}`;
		return i18n.te(key) ? t(key) : t('desktop.errors.failed');
	};

	async function refresh() {
		const current = await connection.getValue();
		linked.value = !!current && !!(await paired(current));
	}

	function follow(next: PairState | null) {
		state.value = next;
		// A failure shows once, here or at the next open.
		if (next?.phase === 'failed') {
			error.value = text(next.error);
			void pairingState.removeValue();
		}
		if (next?.phase === 'paired') void refresh();
	}

	// The permission request must come straight from the click (Firefox).
	function start() {
		error.value = '';
		void askPermission()
			.then(async (granted) => {
				if (!granted) throw new Error('DESKTOP_PERMISSION');
				await browser.runtime.sendMessage({
					type: 'wirevault:desktop-pair',
				});
			})
			.catch((e: Error) => (error.value = text(e.message)));
	}

	async function stop() {
		const current = await connection.getValue();
		if (current) await unpair(current);
		await refresh();
	}

	// A pairing takes at most about two minutes (the app's dialog waits 60 s
	// for its turn and 60 s for the answer): one still running after this
	// lost its background.
	const STUCK_MS = 3 * 60_000;

	const unwatch = pairingState.watch(follow);
	onUnmounted(unwatch);
	onMounted(async () => {
		await refresh();
		const now = await pairingState.getValue();
		if (now?.phase === 'running' || now?.phase === 'code') {
			if (Date.now() - now.since <= STUCK_MS) return follow(now);
			follow({ phase: 'failed', error: 'DESKTOP_TIMEOUT' });
		} else if (now?.phase === 'failed') follow(now);
		// A success is in `linked`.
		else await pairingState.removeValue();
	});
</script>

<template>
	<section class="flex flex-col gap-2" data-testid="desktop-pairing">
		<h2 class="font-medium">{{ t('desktop.title') }}</h2>
		<Alert v-if="error" status="danger" data-testid="desktop-error">{{
			error
		}}</Alert>
		<template v-if="linked">
			<p data-testid="desktop-paired">{{ t('desktop.paired') }}</p>
			<Button
				variant="secondary"
				data-testid="desktop-unpair"
				@click="stop"
				>{{ t('desktop.unpair') }}</Button
			>
		</template>
		<template v-else>
			<p class="text-sm">{{ t('desktop.text') }}</p>
			<p v-if="code" data-testid="desktop-code">
				{{ t('desktop.compare') }}
				<strong class="text-lg tracking-widest">{{ code }}</strong>
			</p>
			<Button
				variant="secondary"
				:loading="busy"
				data-testid="desktop-pair"
				@click="start"
				>{{ t('desktop.pair') }}</Button
			>
		</template>
	</section>
</template>
