<script lang="ts" setup>
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import { askPermission, pair, paired, unpair } from '@@/utils/desktop';
	import { connection } from '@@/utils/session';

	// "Mit der Desktop-App koppeln": once per account; then the popup can
	// unlock through the app.
	const i18n = useI18n();
	const { t } = i18n;
	const linked = ref(false);
	const code = ref('');
	const busy = ref(false);
	const error = ref('');

	const label = () =>
		import.meta.env.FIREFOX
			? 'Firefox'
			: navigator.userAgent.includes('Edg/')
				? 'Edge'
				: 'Chrome';

	async function refresh() {
		const current = await connection.getValue();
		linked.value = !!current && !!(await paired(current));
	}

	// The permission request must come straight from the click (Firefox).
	function start() {
		error.value = '';
		busy.value = true;
		void askPermission()
			.then(async (granted) => {
				if (!granted) throw new Error('DESKTOP_PERMISSION');
				const current = await connection.getValue();
				if (!current) throw new Error('DESKTOP_UNAVAILABLE');
				await pair(current, label(), (shown) => (code.value = shown));
				await refresh();
			})
			.catch((e: Error) => {
				const key = `desktop.errors.${e.message}`;
				error.value = i18n.te(key)
					? t(key)
					: t('desktop.errors.failed');
			})
			.finally(() => {
				code.value = '';
				busy.value = false;
			});
	}

	async function stop() {
		const current = await connection.getValue();
		if (current) await unpair(current);
		await refresh();
	}

	onMounted(refresh);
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
