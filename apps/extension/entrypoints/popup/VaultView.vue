<script lang="ts" setup>
	import { computed, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Checkbox,
		Field,
		Input,
	} from '@wirecore/wirelayer-vue';
	import type { DecryptedItem } from '@wirevault/client/stores/items';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import ItemFields from '@wirevault/ui/ItemFields.vue';
	import { formatBytes } from '@wirevault/ui/attachments';
	import { fieldsOf, fold, str, subtitle } from '@wirevault/ui/itemText';
	import { autoLockMinutes, touch } from '@@/utils/autoLock';
	import { clearClipboardLater } from '@@/utils/clipboard';
	import {
		passkeysOff,
		passkeysOn,
		setPasskeysOn,
		switchOn,
	} from '@@/utils/passkeys';
	import { askAgain, neverHosts } from '@@/utils/never';
	import { lock, urlMatches } from '@@/utils/vault';
	import DesktopPairing from './DesktopPairing.vue';

	// The unlocked vault: search, the current page's items first, details.
	const props = defineProps<{ server: string; offline: boolean }>();
	const { t, locale } = useI18n();
	const items = useItemsStore();
	const query = ref('');
	const selected = ref<string | null>(null);
	// Items whose URL fits the current tab.
	const onPage = ref(new Set<string>());
	const minutes = ref('15');
	const browserOnly = ref(false);
	// The sites where the user said "never" to saving; whether reading or
	// changing that list failed.
	const never = ref<string[]>([]);
	const neverFailed = ref(false);
	// "Passkeys with WireVault", and the sites where the browser answers.
	const passkeys = ref(true);
	const passkeysNot = ref<string[]>([]);

	const haystack = (e: DecryptedItem) =>
		fold(
			[
				e.item.title,
				...fieldsOf(e.item)
					.filter((f) => ['text', 'url', 'email'].includes(f.type))
					.map((f) => str(f)),
			].join('\n')
		);
	const list = computed(() => {
		const needle = fold(query.value.trim());
		const first = (e: DecryptedItem) => Number(onPage.value.has(e.id));
		return [...items.items.values()]
			.filter((e) => !e.deletedAt && haystack(e).includes(needle))
			.sort(
				(a, b) =>
					first(b) - first(a) ||
					a.item.title.localeCompare(b.item.title)
			);
	});
	const entry = computed(() =>
		selected.value ? items.items.get(selected.value) : undefined
	);
	// Listed only: files are opened in the web app.
	const attachments = computed(() =>
		entry.value ? (items.attachments.get(entry.value.id) ?? []) : []
	);

	// With `activeTab`, the tab the popup was opened on; its matches follow
	// the items, which the sync may bring after the view opened.
	const page = browser.tabs
		.query({ active: true, currentWindow: true })
		.then(([tab]) => tab?.url ?? '')
		.catch(() => '');
	let matching = 0;
	async function pageMatches(all: DecryptedItem[]) {
		const mine = ++matching;
		const url = await page;
		if (!/^https?:/.test(url)) return;
		const found = new Set<string>();
		await Promise.all(
			all.flatMap((e) =>
				fieldsOf(e.item)
					.filter((f) => f.type === 'url' && str(f))
					.map(async (f) => {
						if (await urlMatches(str(f), f.match ?? 'domain', url))
							found.add(e.id);
					})
			)
		);
		if (mine === matching) onPage.value = found;
	}
	// The entries, not the map: a write changes the map in place.
	watch(
		() => [...items.items.values()],
		(all) => void pageMatches(all).catch(() => {}),
		{ immediate: true }
	);

	const openWeb = (path: string) =>
		void browser.tabs.create({ url: props.server + path });
	function show(id: string) {
		selected.value = id;
		void touch();
	}
	function copied() {
		void clearClipboardLater();
		void touch();
	}

	async function loadNever() {
		try {
			never.value = await neverHosts();
			neverFailed.value = false;
		} catch {
			neverFailed.value = true;
		}
	}
	async function allow(host: string) {
		try {
			await askAgain(host);
		} catch {
			neverFailed.value = true;
			return;
		}
		await loadNever();
	}
	async function passkeysAgain(host: string) {
		await switchOn(host);
		passkeysNot.value = await passkeysOff();
	}

	onMounted(async () => {
		const stored = await autoLockMinutes.getValue();
		browserOnly.value = stored === 0;
		minutes.value = String(stored || 15);
		await loadNever();
		passkeys.value = await passkeysOn();
		passkeysNot.value = await passkeysOff();
	});
	watch(passkeys, (on) => void setPasskeysOn(on));
	watch([minutes, browserOnly], async ([value, only]) => {
		const n = Math.round(Number(value));
		if (!only && !(n >= 1 && n <= 240)) return;
		await autoLockMinutes.setValue(only ? 0 : n);
		await touch();
	});
</script>

<template>
	<section class="flex flex-col gap-3" data-testid="vault">
		<div class="flex gap-2">
			<Button variant="secondary" data-testid="lock" @click="lock()">{{
				t('lock')
			}}</Button>
			<Button variant="secondary" @click="openWeb('/')">{{
				t('openWeb')
			}}</Button>
		</div>
		<Alert v-if="offline" status="warn" data-testid="offline">{{
			t('offline')
		}}</Alert>

		<article
			v-if="entry"
			class="flex flex-col gap-4"
			data-testid="item-detail"
		>
			<Button variant="secondary" @click="selected = null">{{
				t('back')
			}}</Button>
			<h2 class="text-lg font-semibold">
				{{ entry.item.title || t('vault.untitled') }}
			</h2>
			<ItemFields :entry="entry" @copied="copied" />
			<section
				v-if="attachments.length"
				class="flex flex-col gap-1"
				data-testid="attachments"
			>
				<h3 class="font-medium">{{ t('attachments') }}</h3>
				<ul class="flex flex-col gap-1">
					<li
						v-for="a in attachments"
						:key="a.id"
						class="flex justify-between gap-2"
						data-testid="attachment"
					>
						<span>{{ a.name ?? t('attachmentUnreadable') }}</span>
						<span v-if="a.size !== null" class="text-sm">{{
							formatBytes(a.size, locale)
						}}</span>
					</li>
				</ul>
			</section>
			<Button
				variant="secondary"
				@click="openWeb(`/items/${entry.id}`)"
				>{{ t('openWeb') }}</Button
			>
		</article>

		<template v-else>
			<Input
				v-model="query"
				type="search"
				:aria-label="t('search')"
				:placeholder="t('search')"
				data-testid="search"
			/>
			<ul :aria-label="t('items')" class="flex flex-col gap-1">
				<li v-for="e in list" :key="e.id">
					<button
						type="button"
						class="flex w-full flex-col items-start rounded p-2 text-left"
						data-testid="item"
						@click="show(e.id)"
					>
						<span class="font-medium"
							>{{ e.item.title || t('vault.untitled') }}
							<span
								v-if="onPage.has(e.id)"
								class="text-xs"
								data-testid="on-page"
								>· {{ t('thisPage') }}</span
							></span
						>
						<span class="text-sm">{{ subtitle(e.item) }}</span>
					</button>
				</li>
			</ul>
			<p v-if="!list.length" data-testid="no-items">{{ t('noItems') }}</p>
			<Field :label="t('autoLock')">
				<Input
					v-model="minutes"
					type="number"
					min="1"
					max="240"
					:disabled="browserOnly"
					data-testid="auto-lock"
				/>
			</Field>
			<Checkbox v-model:checked="browserOnly">{{
				t('autoLockBrowser')
			}}</Checkbox>
			<section
				v-if="never.length || neverFailed"
				class="flex flex-col gap-1"
			>
				<h2 class="font-medium">{{ t('neverSave') }}</h2>
				<Alert
					v-if="neverFailed"
					status="danger"
					data-testid="never-error"
					>{{ t('neverFailed') }}</Alert
				>
				<ul class="flex flex-col gap-1">
					<li
						v-for="host in never"
						:key="host"
						class="flex items-center justify-between gap-2"
					>
						<span data-testid="never-host">{{ host }}</span>
						<Button
							variant="secondary"
							:aria-label="t('neverRemove', { host })"
							data-testid="never-remove"
							@click="allow(host)"
							>{{ t('remove') }}</Button
						>
					</li>
				</ul>
			</section>
			<DesktopPairing />
			<Checkbox v-model:checked="passkeys" data-testid="passkeys-on">{{
				t('passkeysOn')
			}}</Checkbox>
			<section v-if="passkeysNot.length" class="flex flex-col gap-1">
				<h2 class="font-medium">{{ t('passkeysOff') }}</h2>
				<ul class="flex flex-col gap-1">
					<li
						v-for="host in passkeysNot"
						:key="host"
						class="flex items-center justify-between gap-2"
					>
						<span data-testid="passkeys-off-host">{{ host }}</span>
						<Button
							variant="secondary"
							:aria-label="t('neverRemove', { host })"
							data-testid="passkeys-off-remove"
							@click="passkeysAgain(host)"
							>{{ t('remove') }}</Button
						>
					</li>
				</ul>
			</section>
		</template>
	</section>
</template>
