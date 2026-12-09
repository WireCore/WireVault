<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Button,
		SidebarNav,
		Tree,
		type SidebarNavItem,
		type TreeNode,
	} from '@wirecore/wirelayer-vue';
	import type { Folder } from '../../stores/items';
	import type { Filter } from './model';

	// The file name is fixed by the plan; the rule wants two words.
	defineOptions({ name: 'VaultSidebar' });

	const TYPES = [
		'login',
		'note',
		'card',
		'identity',
		'sshKey',
		'apiCredential',
	];

	const props = defineProps<{
		filter: Filter;
		folders: Folder[];
		tags: string[];
		admin: boolean;
	}>();
	const emit = defineEmits<{
		select: [filter: Filter];
		folder: [action: 'new' | 'rename' | 'move' | 'delete'];
	}>();
	const { t } = useI18n();

	const key = (f: Filter) => `#${f.kind}:${'value' in f ? f.value : ''}`;
	const filters = new Map<string, Filter>();
	const link = (label: string, f: Filter): SidebarNavItem => {
		filters.set(key(f), f);
		return { label, href: key(f) };
	};

	const items = computed<SidebarNavItem[]>(() => {
		filters.clear();
		return [
			link(t('vault.filterAll'), { kind: 'all' }),
			link(t('vault.filterFavorites'), { kind: 'favorites' }),
			{
				label: t('vault.sectionTypes'),
				children: TYPES.map((type) =>
					link(t(`templates.${type}.name`), {
						kind: 'type',
						value: type,
					})
				),
			},
			...(props.tags.length
				? [
						{
							label: t('vault.sectionTags'),
							children: props.tags.map((tag) =>
								link(tag, { kind: 'tag', value: tag })
							),
						},
					]
				: []),
			link(t('vault.filterTrash'), { kind: 'trash' }),
		];
	});

	const nodes = computed(() => {
		const build = (parent: string | null): TreeNode[] =>
			props.folders
				.filter((f) => f.parentId === parent)
				.sort((a, b) => a.name.localeCompare(b.name))
				.map((f) => ({
					id: f.id,
					label: f.name,
					children: build(f.id),
				}));
		return build(null);
	});

	const pick = (item: SidebarNavItem, event: MouseEvent) => {
		event.preventDefault();
		const f = item.href && filters.get(item.href);
		if (f) emit('select', f);
	};
</script>

<template>
	<div class="flex flex-col gap-4 p-2">
		<SidebarNav
			:items="items"
			:label="t('vault.navLabel')"
			:is-current="(i) => i.href === key(filter)"
			@navigate="pick"
		/>
		<div>
			<h2 class="px-3 text-sm font-semibold">
				{{ t('vault.sectionFolders') }}
			</h2>
			<div class="flex flex-wrap gap-1 px-3 py-1">
				<Button
					size="sm"
					variant="secondary"
					data-testid="folder-new"
					@click="emit('folder', 'new')"
					>{{ t('organize.newFolder') }}</Button
				>
				<template v-if="filter.kind === 'folder'">
					<Button
						v-for="action in ['rename', 'move', 'delete'] as const"
						:key="action"
						size="sm"
						variant="secondary"
						:data-testid="`folder-${action}`"
						@click="emit('folder', action)"
						>{{ t(`organize.${action}Folder`) }}</Button
					>
				</template>
			</div>
			<Tree
				v-if="nodes.length"
				:items="nodes"
				:label="t('vault.sectionFolders')"
				:selected-value="filter.kind === 'folder' ? [filter.value] : []"
				@update:selected-value="
					(ids: string[]) =>
						ids[0] &&
						emit('select', { kind: 'folder', value: ids[0] })
				"
			>
			</Tree>
		</div>
		<nav class="flex flex-col gap-1 px-3">
			<RouterLink :to="{ name: 'health' }">{{
				t('health.nav')
			}}</RouterLink>
			<RouterLink :to="{ name: 'transfer' }">{{
				t('transfer.nav')
			}}</RouterLink>
			<RouterLink to="/orgs">{{ t('orgs.nav') }}</RouterLink>
			<RouterLink :to="{ name: 'settings' }">{{
				t('home.settings')
			}}</RouterLink>
			<RouterLink v-if="admin" :to="{ name: 'admin' }">{{
				t('home.admin')
			}}</RouterLink>
		</nav>
	</div>
</template>
