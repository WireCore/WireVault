<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import { useHealthStore } from '@wirevault/client/stores/health';
	import { useItemsStore } from '@wirevault/client/stores/items';

	const { t } = useI18n();
	const health = useHealthStore();
	const items = useItemsStore();
	const failed = ref(false);

	const title = (id: string) =>
		items.items.get(id)?.item.title || t('health.untitled');
	const leaked = computed(() => health.results?.leaked ?? []);
	const weak = computed(() => health.results?.weak ?? []);
	const exposed = computed(() => health.exposed());
	const exposedCount = computed(() =>
		exposed.value.reduce((n, g) => n + g.itemIds.length, 0)
	);
	const vaultOf = (id: string) => items.vaults.find((v) => v.id === id);
	const doneError = ref(false);
	async function done(vaultId: string) {
		doneError.value = false;
		try {
			await items.clearExposure(vaultId);
		} catch {
			doneError.value = true;
		}
	}
	const reused = computed(() => [...new Set(health.results?.reused.flat())]);

	async function run() {
		failed.value = false;
		try {
			// Opened directly (reload): the items are not decrypted yet.
			if (!items.vaults.length) await items.load();
			await health.run();
		} catch {
			failed.value = true;
		}
	}
	onMounted(run);
</script>

<template>
	<main class="mx-auto flex max-w-3xl flex-col gap-6 p-6">
		<header class="flex flex-col gap-1">
			<h1 class="text-xl font-semibold">{{ t('health.title') }}</h1>
			<p>{{ t('health.subtitle') }}</p>
			<RouterLink :to="{ name: 'home' }">{{
				t('health.back')
			}}</RouterLink>
		</header>

		<Alert v-if="failed" status="danger">{{ t('health.failed') }}</Alert>
		<Alert v-if="health.disabled" status="info" data-testid="health-off">{{
			t('health.off')
		}}</Alert>
		<Alert
			v-if="health.results?.unchecked"
			status="warn"
			data-testid="health-unchecked"
			>{{
				t(
					'health.unchecked',
					{ count: health.results.unchecked },
					health.results.unchecked
				)
			}}</Alert
		>

		<div class="flex items-center gap-4">
			<Button
				data-testid="health-rerun"
				:disabled="health.running"
				@click="run"
				>{{ t('health.rerun') }}</Button
			>
			<span v-if="health.running" role="status">{{
				t('health.running', health.progress)
			}}</span>
		</div>

		<template v-if="health.results">
			<dl class="flex gap-8" data-testid="health-summary">
				<div
					v-for="k in ['leaked', 'weak', 'reused'] as const"
					:key="k"
				>
					<dt>{{ t(`health.${k}`) }}</dt>
					<dd
						class="text-2xl font-semibold"
						:data-testid="`count-${k}`"
					>
						{{
							k === 'leaked'
								? leaked.length
								: k === 'weak'
									? weak.length
									: reused.length
						}}
					</dd>
				</div>
				<div v-if="exposedCount">
					<dt>{{ t('health.exposed') }}</dt>
					<dd
						class="text-2xl font-semibold"
						data-testid="count-exposed"
					>
						{{ exposedCount }}
					</dd>
				</div>
			</dl>

			<section data-testid="list-leaked" class="flex flex-col gap-1">
				<h2 class="font-semibold">{{ t('health.leakedHeading') }}</h2>
				<p v-if="!leaked.length">{{ t('health.none') }}</p>
				<RouterLink
					v-for="l in leaked"
					:key="l.itemId + l.fieldId"
					:to="{ name: 'item', params: { id: l.itemId } }"
					>{{ title(l.itemId) }} ({{
						t('health.inBreaches', { count: l.count }, l.count)
					}})</RouterLink
				>
			</section>
			<section data-testid="list-weak" class="flex flex-col gap-1">
				<h2 class="font-semibold">{{ t('health.weakHeading') }}</h2>
				<p v-if="!weak.length">{{ t('health.none') }}</p>
				<RouterLink
					v-for="id in weak"
					:key="id"
					:to="{ name: 'item', params: { id } }"
					>{{ title(id) }}</RouterLink
				>
			</section>
			<section data-testid="list-reused" class="flex flex-col gap-1">
				<h2 class="font-semibold">{{ t('health.reusedHeading') }}</h2>
				<p v-if="!reused.length">{{ t('health.none') }}</p>
				<RouterLink
					v-for="id in reused"
					:key="id"
					:to="{ name: 'item', params: { id } }"
					>{{ title(id) }}</RouterLink
				>
			</section>
			<section
				v-if="exposed.length"
				data-testid="list-exposed"
				class="flex flex-col gap-3"
			>
				<h2 class="font-semibold">{{ t('health.exposedHeading') }}</h2>
				<p>{{ t('health.exposedHint') }}</p>
				<Alert v-if="doneError" status="danger">{{
					t('errors.generic')
				}}</Alert>
				<div
					v-for="g in exposed"
					:key="g.vaultId"
					:data-testid="`exposed-${g.vaultId}`"
					class="flex flex-col gap-1"
				>
					<h3 class="font-medium">{{ vaultOf(g.vaultId)?.name }}</h3>
					<RouterLink
						v-for="id in g.itemIds"
						:key="id"
						:to="{ name: 'item', params: { id } }"
						>{{ title(id) }}</RouterLink
					>
					<Button
						v-if="vaultOf(g.vaultId)?.role === 'manage'"
						size="sm"
						variant="secondary"
						:data-testid="`exposed-done-${g.vaultId}`"
						@click="done(g.vaultId)"
						>{{ t('health.exposedDone') }}</Button
					>
				</div>
			</section>
		</template>
	</main>
</template>
