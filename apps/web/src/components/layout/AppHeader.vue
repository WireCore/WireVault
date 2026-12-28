<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { RouterLink, useRouter } from 'vue-router';
	import { Lock, Plus, Search } from '@lucide/vue';
	import {
		Avatar,
		Button,
		CommandPalette,
		Kbd,
		Menu,
		type CommandItem,
		type MenuEntry,
	} from '@wirecore/wirelayer-vue';
	import { subtitle } from '@wirevault/ui/itemText';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { targetVault } from '@wirevault/client/model';
	import { useAppHost } from '../../host';
	import { useNavAct } from './nav';

	const { t } = useI18n();
	const router = useRouter();
	const items = useItemsStore();
	const session = useSessionStore();
	const vault = useVaultStore();
	const host = useAppHost();
	const act = useNavAct();
	// Known vaults, but none to write to.
	const readOnly = computed(
		() => items.vaults.length > 0 && !targetVault(items.vaults)
	);

	// Quick search (Ctrl K / ⌘ K): the items outside the trash, then actions.
	const searchOpen = ref(false);
	const query = ref('');
	const commands = computed<CommandItem[]>(() => {
		const vaults = new Map(items.vaults.map((v) => [v.id, v.name]));
		const entries = [...items.items.values()]
			.filter((e) => !e.deletedAt)
			.map((e) => ({
				value: `item:${e.id}`,
				label: e.item.title,
				group: t('layout.groupItems'),
				description: [subtitle(e.item), vaults.get(e.vaultId)]
					.filter(Boolean)
					.join(', '),
				keywords: items.metas.get(e.id)?.tags ?? [],
			}));
		return [
			...entries,
			{
				value: 'lock',
				label: t('layout.lockVault'),
				group: t('layout.groupActions'),
			},
		];
	});
	function run(value: string) {
		if (value === 'lock') void vault.lock();
		else
			void router.push({
				name: 'item',
				params: { id: value.slice('item:'.length) },
			});
	}

	// The desktop app knows the account's id only.
	const email = computed(() => session.user?.email ?? '');
	const accountMenu = computed<MenuEntry[]>(() => {
		const settings = {
			value: 'settings',
			label: t('home.settings'),
			to: { name: 'settings' },
		};
		return [
			email.value
				? {
						type: 'group' as const,
						label: t('home.signedInAs', { email: email.value }),
						items: [settings],
					}
				: settings,
			{ type: 'separator' as const },
			{ value: 'signOut', label: t(host.signOutLabel ?? 'home.signOut') },
		];
	});
	function account(value: string) {
		if (value === 'signOut') void host.signOut();
	}
</script>

<template>
	<!-- The search sits in the middle; on narrow screens it takes the room the
	buttons leave. 420 px: the search field's width in the boards. -->
	<div
		class="grid min-h-14 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 pe-4 md:grid-cols-[minmax(0,1fr)_minmax(0,420px)_minmax(0,1fr)]"
	>
		<!-- "New item" lies in the field's end: beside the search button, as a
		button cannot hold another. -->
		<div class="relative min-w-0 md:col-start-2">
			<Button
				variant="outline"
				:leading-icon="Search"
				class="h-9 w-full min-w-0 justify-start pe-12 sm:pe-[7.25rem] font-normal text-muted"
				data-testid="quick-search"
				@click="searchOpen = true"
				><span class="min-w-0 flex-1 truncate text-start">{{
					t('layout.search')
				}}</span
				><Kbd hotkey="mod+k" class="max-sm:hidden"
			/></Button>
			<Button
				:leading-icon="Plus"
				:title="t('editor.newItem')"
				variant="primary"
				size="xs"
				class="absolute end-1.5 top-1.5"
				data-testid="new-item"
				:disabled="readOnly"
				@click="act({ kind: 'newItem' })"
				><span class="max-sm:sr-only">{{
					t('layout.add')
				}}</span></Button
			>
		</div>
		<div class="flex items-center gap-3 justify-self-end">
			<Button
				variant="text"
				size="sm"
				:leading-icon="Lock"
				data-testid="lock"
				@click="vault.lock()"
				><span class="max-sm:sr-only">{{
					t('vault.lock')
				}}</span></Button
			>
			<Menu
				:items="accountMenu"
				placement="bottom-end"
				:link-as="RouterLink"
				@select="account"
			>
				<Avatar
					as="button"
					:name="
						email
							? t('layout.account', { name: email })
							: t('layout.accountUnknown')
					"
					:initials="email.slice(0, 1).toUpperCase() || undefined"
					size="sm"
					:src="session.user?.image ?? undefined"
					data-testid="account-menu"
				/>
			</Menu>
		</div>
		<CommandPalette
			v-model:open="searchOpen"
			:items="commands"
			:placeholder="t('layout.searchLabel')"
			:empty-text="t('layout.nothingFound', { query })"
			clear-query-on-close
			highlight
			@filter-change="query = $event"
			@select="run"
		/>
	</div>
</template>
