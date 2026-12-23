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
	import type { Folder, VaultInfo } from '@wirevault/client/stores/items';
	import type { OrgInfo } from '@wirevault/client/stores/orgs';
	import type { Filter } from './model';
	import { BUILTIN_TYPES } from '@wirevault/ui/itemTypes';
	import RotationStatus from './RotationStatus.vue';
	import { DRAG_TYPE, droppedIds } from './selection';
	import {
		useDataStore,
		type DataScope,
	} from '@wirevault/client/stores/data';
	import { useRotationStore } from '@wirevault/client/stores/rotation';
	import { useEmergencyStore } from '@wirevault/client/stores/emergency';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';

	// The file name is fixed by the plan; the rule wants two words.
	defineOptions({ name: 'VaultSidebar' });

	const props = defineProps<{
		filter: Filter;
		folders: Folder[];
		tags: string[];
		// `t:<id>` types of the items, with their template's name.
		customTypes: { value: string; label: string }[];
		admin: boolean;
		vaults: VaultInfo[];
		orgs: OrgInfo[];
	}>();
	const emit = defineEmits<{
		select: [filter: Filter];
		folder: [action: 'new' | 'rename' | 'move' | 'delete'];
		createVault: [orgId: string];
		collection: [action: 'new' | 'rename' | 'delete', scope: DataScope];
		drop: [target: { kind: 'folder' | 'vault'; id: string }, ids: string[]];
	}>();
	const { t } = useI18n();
	const rotation = useRotationStore();
	const data = useDataStore();
	const emergency = useEmergencyStore();
	const orgStore = useOrgsStore();
	// Other accounts' vaults through emergency access: their own area per
	// owner, never among the own vaults.
	const emergencyGroups = computed(() => {
		const byContact = new Map<
			string,
			{ ownerName: string; vaults: typeof emergency.vaults }
		>();
		for (const v of emergency.vaults) {
			const group = byContact.get(v.contactId) ?? {
				ownerName: v.ownerName,
				vaults: [],
			};
			group.vaults.push(v);
			byContact.set(v.contactId, group);
		}
		return [...byContact].map(([contactId, g]) => ({ contactId, ...g }));
	});
	// A rotation of this vault runs, here or on another device.
	const rotating = (v: VaultInfo) =>
		!!v.rotating ||
		(rotation.progress?.kind === 'vault' && rotation.progress.id === v.id);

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
			link(t('vault.filterShared'), { kind: 'shared' }),
			{
				label: t('vault.sectionTypes'),
				children: [
					...BUILTIN_TYPES.map((value) => ({
						value,
						label: t(`templates.${value}.name`),
					})),
					...props.customTypes,
				].map(({ value, label }) =>
					link(label, { kind: 'type', value })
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

	// Readable vaults (the store holds no others): private first, then per org.
	const groups = computed(() => [
		{
			id: 'private',
			name: t('vault.groupPrivate'),
			vaults: props.vaults.filter((v) => !v.orgId),
			org: undefined,
		},
		...props.orgs.map((o) => ({
			id: o.id,
			name: o.name,
			vaults: props.vaults.filter((v) => v.orgId === o.id),
			org: o,
		})),
	]);
	const isVault = (id: string) =>
		props.filter.kind === 'vault' && props.filter.value === id;
	// Whatever keeps the org from showing vaults, as a text; null: it is ready.
	const waiting = (o: OrgInfo) =>
		orgStore.recoveryNeeded.includes(o.id)
			? t('orgs.recoveryNeededShort')
			: o.status !== 'ready'
				? t(`orgs.wait.${o.status}`)
				: !o.orgKey
					? t('orgs.noOrgKey')
					: null;

	// Own collections, then per org its own: changed by owners and admins.
	const collectionGroups = computed(() =>
		[
			{
				id: 'user',
				name: t('collections.personal'),
				scope: { kind: 'user' } as DataScope,
				ready: true,
			},
			...props.orgs.map((o) => ({
				id: o.id,
				name: o.name,
				scope: { kind: 'org' as const, orgId: o.id },
				ready: !waiting(o) && !!o.membership.key,
			})),
		]
			.map((g) => ({
				...g,
				entries: data.collections(g.scope),
				canEdit: g.ready && data.canEdit(g.scope),
			}))
			.filter((g) => g.entries.length || g.canEdit)
	);
	const isCollection = (id: string) =>
		props.filter.kind === 'collection' && props.filter.id === id;

	// Entries of the list dragged onto a folder or a vault (the bulk bar
	// skips what the vault does not take).
	function over(event: DragEvent) {
		if (!event.dataTransfer?.types.includes(DRAG_TYPE)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = 'move';
	}
	function drop(event: DragEvent, kind: 'folder' | 'vault', id: string) {
		const ids = droppedIds(event);
		if (!ids.length) return;
		event.preventDefault();
		emit('drop', { kind, id }, ids);
	}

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
		<section class="flex flex-col gap-2 px-3">
			<h2 class="text-sm font-semibold">
				{{ t('vault.sectionVaults') }}
			</h2>
			<div
				v-for="group in groups"
				:key="group.id"
				:data-testid="`group-${group.id}`"
				class="flex flex-col gap-1"
			>
				<h3 class="text-sm">{{ group.name }}</h3>
				<p v-if="group.org && waiting(group.org)" class="text-sm">
					{{ waiting(group.org) }}
				</p>
				<RotationStatus
					v-if="group.org"
					:id="group.org.id"
					kind="org"
					:stale="!!group.org.orgKey?.stale"
				/>
				<Button
					v-for="v in group.vaults"
					:key="v.id"
					size="sm"
					variant="secondary"
					:data-testid="`vault-${v.id}`"
					:aria-pressed="isVault(v.id)"
					@click="emit('select', { kind: 'vault', value: v.id })"
					@dragover="over"
					@drop="drop($event, 'vault', v.id)"
					>{{ v.name
					}}<template v-if="rotating(v)">
						(<RotationStatus
							:id="v.id"
							kind="vault"
							:rotating="!!v.rotating"
						/>)</template
					><template v-else-if="v.keyStale">
						({{ t('vault.rotationRecommended') }})</template
					></Button
				>
				<!-- As the server allows it: any member with a membership key,
				once the org has keys, and not while WireCloud suspended it. -->
				<Button
					v-if="
						group.org &&
						group.org.orgKey &&
						group.org.membership.key &&
						!group.org.wirecloud?.suspended
					"
					size="sm"
					:data-testid="`vault-new-${group.id}`"
					@click="emit('createVault', group.id)"
					>{{ t('vault.newVault') }}</Button
				>
			</div>
		</section>
		<section
			v-for="group in emergencyGroups"
			:key="group.contactId"
			:data-testid="`emergency-group-${group.contactId}`"
			class="flex flex-col gap-1 px-3"
		>
			<h2 class="text-sm font-semibold">
				{{ t('emergency.section', { name: group.ownerName }) }}
			</h2>
			<RouterLink
				v-for="v in group.vaults"
				:key="v.id"
				:to="{
					name: 'emergency-vault',
					params: { contactId: group.contactId },
					query: { vault: v.id },
				}"
				class="text-sm"
				>{{ v.name }}</RouterLink
			>
		</section>
		<section class="flex flex-col gap-2 px-3">
			<h2 class="text-sm font-semibold">
				{{ t('collections.title') }}
			</h2>
			<div
				v-for="group in collectionGroups"
				:key="group.id"
				:data-testid="`collections-${group.id}`"
				role="group"
				:aria-label="group.name"
				class="flex flex-col gap-1"
			>
				<h3 class="text-sm">{{ group.name }}</h3>
				<Button
					v-for="c in group.entries"
					:key="c.id"
					size="sm"
					variant="secondary"
					:data-testid="`collection-${c.id}`"
					:aria-pressed="isCollection(c.id)"
					@click="
						emit('select', {
							kind: 'collection',
							scope: group.scope,
							id: c.id,
						})
					"
					>{{ c.def.name }}</Button
				>
				<div v-if="group.canEdit" class="flex flex-wrap gap-1">
					<Button
						size="sm"
						:data-testid="`collection-new-${group.id}`"
						@click="emit('collection', 'new', group.scope)"
						>{{ t('collections.new') }}</Button
					>
					<template
						v-if="group.entries.some((c) => isCollection(c.id))"
					>
						<Button
							v-for="action in ['rename', 'delete'] as const"
							:key="action"
							size="sm"
							variant="secondary"
							:data-testid="`collection-${action}`"
							@click="emit('collection', action, group.scope)"
							>{{ t(`collections.${action}`) }}</Button
						>
					</template>
				</div>
			</div>
		</section>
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
				<template #node="{ node }">
					<span
						:data-testid="`folder-drop-${node.id}`"
						@dragover="over"
						@drop="drop($event, 'folder', node.id)"
						>{{ node.label }}</span
					>
				</template>
			</Tree>
		</div>
		<nav class="flex flex-col gap-1 px-3">
			<RouterLink :to="{ name: 'health' }">{{
				t('health.nav')
			}}</RouterLink>
			<!-- A path: routers without the page (tests) only warn. -->
			<RouterLink to="/duplicates">{{ t('duplicates.nav') }}</RouterLink>
			<RouterLink :to="{ name: 'transfer' }">{{
				t('transfer.nav')
			}}</RouterLink>
			<RouterLink :to="{ name: 'sends' }">{{ t('send.nav') }}</RouterLink>
			<RouterLink to="/orgs">{{ t('orgs.nav') }}</RouterLink>
			<RouterLink to="/emergency">{{ t('emergency.nav') }}</RouterLink>
			<RouterLink :to="{ name: 'settings' }">{{
				t('home.settings')
			}}</RouterLink>
			<RouterLink v-if="admin" :to="{ name: 'admin' }">{{
				t('home.admin')
			}}</RouterLink>
		</nav>
	</div>
</template>
