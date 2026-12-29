<script lang="ts" setup>
	import { computed, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Avatar,
		Button,
		Checkbox,
		Field,
		Input,
	} from '@wirecore/wirelayer-vue';
	import { itemIcon } from '@wirevault/client/lib/imageData';
	import { avatarIcon } from '@wirevault/ui/icons';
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
	import { urlMatches } from '@@/utils/vault';
	import DesktopPairing from './DesktopPairing.vue';

	// The unlocked vault: search, the current page's items first, details;
	// with `settings`, the settings page instead of the list.
	const props = defineProps<{
		server: string;
		offline: boolean;
		settings: boolean;
	}>();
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
	// The tab's host heads the items that fit it.
	const pageHost = ref('');
	const groups = computed(() => {
		const here = list.value.filter((e) => onPage.value.has(e.id));
		const rest = list.value.filter((e) => !onPage.value.has(e.id));
		return [
			{ key: 'page', title: pageHost.value, entries: here },
			{
				key: 'rest',
				title: here.length ? t('items') : '',
				entries: rest,
			},
		].filter((g) => g.entries.length);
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
		pageHost.value = new URL(url).host;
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
	<section class="flex min-h-0 flex-1 flex-col" data-testid="vault">
		<Alert v-if="offline" status="warn" class="m-3" data-testid="offline">{{
			t('offline')
		}}</Alert>

		<article
			v-if="entry && !settings"
			class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
			data-testid="item-detail"
		>
			<Button variant="secondary" @click="selected = null">{{
				t('back')
			}}</Button>
			<h2
				class="break-words text-lg font-semibold"
				:title="entry.item.title"
			>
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

		<div
			v-else-if="settings"
			class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
		>
			<h2 class="text-xl font-semibold tracking-tight">
				{{ t('settings') }}
			</h2>
			<DesktopPairing />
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
				<h3 class="font-medium">{{ t('neverSave') }}</h3>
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
						<span
							class="min-w-0 break-all"
							data-testid="never-host"
							>{{ host }}</span
						>
						<Button
							variant="secondary"
							size="sm"
							:aria-label="t('neverRemove', { host })"
							data-testid="never-remove"
							@click="allow(host)"
							>{{ t('remove') }}</Button
						>
					</li>
				</ul>
			</section>
			<Checkbox v-model:checked="passkeys" data-testid="passkeys-on">{{
				t('passkeysOn')
			}}</Checkbox>
			<section v-if="passkeysNot.length" class="flex flex-col gap-1">
				<h3 class="font-medium">{{ t('passkeysOff') }}</h3>
				<ul class="flex flex-col gap-1">
					<li
						v-for="host in passkeysNot"
						:key="host"
						class="flex items-center justify-between gap-2"
					>
						<span
							class="min-w-0 break-all"
							data-testid="passkeys-off-host"
							>{{ host }}</span
						>
						<Button
							variant="secondary"
							size="sm"
							:aria-label="t('neverRemove', { host })"
							data-testid="passkeys-off-remove"
							@click="passkeysAgain(host)"
							>{{ t('remove') }}</Button
						>
					</li>
				</ul>
			</section>
		</div>

		<template v-else>
			<div class="px-2.5 pt-2.5 pb-1">
				<Input
					v-model="query"
					type="search"
					:aria-label="t('search')"
					:placeholder="t('searchVault')"
					data-testid="search"
				/>
			</div>
			<div
				class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-1"
			>
				<template v-for="g in groups" :key="g.key">
					<h2
						v-if="g.title"
						class="px-2.5 pt-1.5 pb-0.5 text-xs font-semibold text-muted"
						:data-testid="g.key === 'page' ? 'on-page' : undefined"
					>
						{{ g.title }}
					</h2>
					<ul
						:aria-label="g.title || t('items')"
						class="flex flex-col gap-0.5"
					>
						<li v-for="e in g.entries" :key="e.id">
							<button
								type="button"
								class="flex min-h-[54px] w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left focus-visible:outline-2 focus-visible:outline-fg"
								:class="
									g.key === 'page'
										? 'bg-line hover:bg-line-2'
										: 'hover:bg-line'
								"
								data-testid="item"
								@click="show(e.id)"
							>
								<Avatar
									aria-hidden="true"
									shape="square"
									:name="e.item.title || t('vault.untitled')"
									v-bind="avatarIcon(itemIcon(e.item))"
									class="shrink-0"
								/>
								<span class="flex min-w-0 flex-1 flex-col">
									<span
										class="truncate text-sm font-semibold"
										:title="e.item.title"
										>{{
											e.item.title || t('vault.untitled')
										}}</span
									>
									<span
										class="truncate text-xs text-muted"
										:title="subtitle(e.item)"
										>{{ subtitle(e.item) }}</span
									>
								</span>
							</button>
						</li>
					</ul>
				</template>
				<p
					v-if="!list.length"
					class="p-3 text-muted"
					data-testid="no-items"
				>
					{{ t('noItems') }}
				</p>
			</div>
			<footer class="border-t border-line p-2.5">
				<Button variant="text" block @click="openWeb('/')">{{
					t('openVault')
				}}</Button>
			</footer>
		</template>
	</section>
</template>
