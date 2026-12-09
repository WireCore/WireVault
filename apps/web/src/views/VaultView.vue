<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import {
		Alert,
		AppShell,
		Button,
		Input,
		NativeSelect,
	} from '@wirecore/wirelayer-vue';
	import ItemDetail from '../components/vault/ItemDetail.vue';
	import ItemList from '../components/vault/ItemList.vue';
	import Sidebar from '../components/vault/Sidebar.vue';
	import { visible, type Filter, type Sort } from '../components/vault/model';
	import { useItemsStore } from '../stores/items';
	import { useSessionStore } from '../stores/session';
	import { useVaultStore } from '../stores/vault';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const items = useItemsStore();
	const session = useSessionStore();
	const vault = useVaultStore();

	const filter = ref<Filter>({ kind: 'all' });
	const query = ref('');
	const sort = ref<Sort>('name');
	const error = ref(false);
	const navOpen = ref(false);

	onMounted(async () => {
		// Coming back from Settings: the data is still here.
		if (items.vaults.length) return;
		try {
			await items.load();
		} catch {
			error.value = true;
		}
	});

	const entries = computed(() =>
		visible(
			items.items.values(),
			items.metas,
			items.folders,
			filter.value,
			query.value,
			sort.value
		)
	);
	// A broken item has no title to filter on: it shows with all items only.
	const unreadable = computed(() =>
		filter.value.kind === 'all' && !query.value.trim()
			? [...items.unreadable]
			: []
	);
	const tags = computed(() =>
		[...new Set([...items.metas.values()].flatMap((m) => m.tags))].sort()
	);
	const selected = computed(() => {
		const id = route.params.id;
		return typeof id === 'string' ? items.items.get(id) : undefined;
	});

	const sortItems = computed(() =>
		(
			[
				['name', 'sortName'],
				['modified', 'sortModified'],
				['created', 'sortCreated'],
				['lastUsed', 'sortLastUsed'],
			] as const
		).map(([value, key]) => ({ value, label: t(`vault.${key}`) }))
	);

	function choose(next: Filter) {
		filter.value = next;
		navOpen.value = false;
	}

	// Copying counts as use. It goes into the meta, so the item keeps its revision.
	function used() {
		if (!selected.value) return;
		void items
			.setMeta(selected.value.id, {
				lastUsedAt: new Date().toISOString(),
			})
			.catch(() => {});
	}

	async function signOut() {
		await session.signOut();
		await router.push({ name: 'login' });
	}
</script>

<template>
	<AppShell v-model:navbar-open="navOpen" :navbar-label="t('vault.navLabel')">
		<template #header>
			<div
				class="flex w-full items-center justify-between gap-2 px-4 py-2"
			>
				<span class="font-semibold">{{ t('app.name') }}</span>
				<span class="text-sm">{{
					t('home.signedInAs', { email: session.user?.email })
				}}</span>
				<div class="flex gap-2">
					<Button variant="secondary" @click="vault.lock()">{{
						t('vault.lock')
					}}</Button>
					<Button variant="secondary" @click="signOut">{{
						t('home.signOut')
					}}</Button>
				</div>
			</div>
		</template>
		<template #navbar>
			<Sidebar
				:filter="filter"
				:folders="items.folders"
				:tags="tags"
				:admin="session.user?.instanceRole === 'admin'"
				@select="choose"
			/>
		</template>

		<Alert v-if="error" status="danger">{{ t('vault.loadFailed') }}</Alert>
		<div class="grid gap-4 p-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
			<section class="flex flex-col gap-3">
				<div class="flex gap-2">
					<Input
						v-model="query"
						type="search"
						:aria-label="t('vault.search')"
						:placeholder="t('vault.search')"
						class="grow"
					/>
					<NativeSelect
						v-model="sort"
						data-testid="sort"
						:items="sortItems"
						:aria-label="t('vault.sortBy')"
					/>
				</div>
				<p v-if="!entries.length && !unreadable.length">
					{{ t('vault.empty') }}
				</p>
				<ItemList
					:entries="entries"
					:unreadable="unreadable"
					:selected="selected?.id"
				/>
			</section>
			<ItemDetail
				v-if="selected"
				:key="selected.id"
				:entry="selected"
				@copied="used"
			/>
			<p v-else>{{ t('vault.pickItem') }}</p>
		</div>
	</AppShell>
</template>
