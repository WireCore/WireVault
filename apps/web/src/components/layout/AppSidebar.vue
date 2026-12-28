<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		RouterLink,
		useRoute,
		useRouter,
		type RouteLocationRaw,
	} from 'vue-router';
	import {
		Copy,
		ArrowLeftRight,
		Building2,
		Folder as FolderIcon,
		KeyRound,
		Layers,
		LifeBuoy,
		Lock,
		Library,
		Plus,
		Send,
		Settings,
		ShieldCheck,
		ShieldUser,
		Star,
		Trash2,
		Users,
		Vault,
	} from '@lucide/vue';
	import {
		Button,
		IconButton,
		SidebarNav,
		Tree,
		type SidebarNavItem,
		type TreeNode,
	} from '@wirecore/wirelayer-vue';
	import WvLogo from '@wirevault/ui/Logo.vue';
	import type { VaultInfo } from '@wirevault/client/stores/items';
	import type { OrgInfo } from '@wirevault/client/stores/orgs';
	import type { Filter } from '../vault/model';
	import { BUILTIN_TYPES } from '@wirevault/ui/itemTypes';
	import RotationStatus from '../vault/RotationStatus.vue';
	import { DRAG_TYPE, droppedIds } from '../vault/selection';
	import {
		useDataStore,
		type DataScope,
	} from '@wirevault/client/stores/data';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useRotationStore } from '@wirevault/client/stores/rotation';
	import { useEmergencyStore } from '@wirevault/client/stores/emergency';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useNavStore, type NavAction } from './nav';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const rotation = useRotationStore();
	const data = useDataStore();
	const emergency = useEmergencyStore();
	const items = useItemsStore();
	const orgStore = useOrgsStore();
	const session = useSessionStore();
	const nav = useNavStore();
	// Only the vault page shows the filter as current; elsewhere the page is.
	const onVault = computed(
		() => route.name === 'home' || route.name === 'item'
	);
	const filter = computed<Filter | { kind: 'none' }>(() =>
		onVault.value ? nav.filter : { kind: 'none' }
	);

	const admin = computed(
		() => session.user?.instanceRole === 'admin' && !session.wirecloud
	);
	const folders = computed(() => items.folders);
	const vaults = computed(() => items.vaults);
	const orgs = computed(() =>
		orgStore.orgs.filter((o) => !orgStore.locked.includes(o.id))
	);
	const tags = computed(() =>
		[...new Set([...items.metas.values()].flatMap((m) => m.tags))].sort()
	);
	// Custom types of the items, by template name.
	const customTypes = computed(() => {
		const found = new Map<string, string>();
		for (const e of items.items.values()) {
			const type = e.item.type;
			if (!type.startsWith('t:') || e.deletedAt) continue;
			const name = data.templateFor(type, e.vaultId)?.name;
			if (name || !found.has(type))
				found.set(type, name ?? t('types.unknown'));
		}
		return [...found]
			.map(([value, label]) => ({ value, label }))
			.sort((a, b) => a.label.localeCompare(b.label));
	});

	// Chosen on another page: the vault opens with it.
	function select(next: Filter) {
		nav.filter = next;
		if (!onVault.value) void router.push({ name: 'home' });
	}
	// The dialogs live on the vault page: it runs the action, opened first.
	// A navigation that ends elsewhere (a guard sent it to the unlock page,
	// say) drops the action.
	function act(next: NavAction) {
		nav.request(next);
		if (onVault.value) return;
		const done = router.afterEach((to, _from, failure) => {
			done();
			if (failure || (to.name !== 'home' && to.name !== 'item'))
				nav.action = null;
		});
		void router.push({ name: 'home' }).catch(() => (nav.action = null));
	}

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

	const key = (f: Filter | { kind: 'none' }) =>
		`#${f.kind}:${'value' in f ? f.value : ''}`;
	// The links and, by their href, the filters they choose.
	const filterNav = computed(() => {
		const filters = new Map<string, Filter>();
		const link = (
			label: string,
			f: Filter,
			icon?: SidebarNavItem['icon']
		): SidebarNavItem => {
			filters.set(key(f), f);
			return { label, href: key(f), icon };
		};
		const items: SidebarNavItem[] = [
			link(t('vault.filterAll'), { kind: 'all' }, Layers),
			link(t('vault.filterFavorites'), { kind: 'favorites' }, Star),
			link(t('vault.filterShared'), { kind: 'shared' }, Users),
			link(t('vault.filterTrash'), { kind: 'trash' }, Trash2),
			{
				label: t('vault.sectionTypes'),
				children: [
					...BUILTIN_TYPES.map((value) => ({
						value,
						label: t(`templates.${value}.name`),
					})),
					...customTypes.value,
				].map(({ value, label }) =>
					link(label, { kind: 'type', value })
				),
			},
			...(tags.value.length
				? [
						{
							label: t('vault.sectionTags'),
							children: tags.value.map((tag) =>
								link(tag, { kind: 'tag', value: tag })
							),
						},
					]
				: []),
		];
		return { items, filters };
	});

	// The pages below the vault: those of the boards first, then the ones
	// without (duplicates, transfer, administration).
	const pageItems = computed<SidebarNavItem[]>(() => [
		{ label: t('health.nav'), to: { name: 'health' }, icon: ShieldCheck },
		{ label: t('generatorPage.nav'), to: '/generator', icon: KeyRound },
		{ label: t('send.nav'), to: { name: 'sends' }, icon: Send },
		// Paths: routers without the page (tests) only warn.
		{ label: t('orgs.nav'), to: '/orgs', icon: Building2 },
		{ label: t('emergency.nav'), to: '/emergency', icon: LifeBuoy },
		{ label: t('duplicates.nav'), to: '/duplicates', icon: Copy },
		{
			label: t('transfer.nav'),
			to: { name: 'transfer' },
			icon: ArrowLeftRight,
		},
		{ label: t('home.settings'), to: { name: 'settings' }, icon: Settings },
		...(admin.value
			? [
					{
						label: t('home.admin'),
						to: { name: 'admin' },
						icon: ShieldUser,
					},
				]
			: []),
	]);
	// The page or one below it (`/orgs/:id` under Organisations).
	function currentPage(item: SidebarNavItem) {
		if (!item.to) return false;
		const path = router.resolve(item.to as RouteLocationRaw).path;
		return route.path === path || route.path.startsWith(`${path}/`);
	}

	const nodes = computed(() => {
		const build = (parent: string | null): TreeNode[] =>
			folders.value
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
			vaults: vaults.value.filter((v) => !v.orgId),
			org: undefined,
		},
		...orgs.value.map((o) => ({
			id: o.id,
			name: o.name,
			vaults: vaults.value.filter((v) => v.orgId === o.id),
			org: o,
		})),
	]);
	const isVault = (id: string) =>
		filter.value.kind === 'vault' && filter.value.value === id;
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
			...orgs.value.map((o) => ({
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
		filter.value.kind === 'collection' && filter.value.id === id;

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
		// Moving items never waits for another page: only the vault page's
		// own list can be dropped here.
		if (onVault.value)
			nav.request({ kind: 'drop', target: { kind, id }, ids });
	}

	const pick = (item: SidebarNavItem, event: MouseEvent) => {
		event.preventDefault();
		const f = item.href && filterNav.value.filters.get(item.href);
		if (f) select(f);
	};
	// A row of the sidebar: a text button like the SidebarNav's links.
	const row = (current: boolean) => [
		'h-9 w-full justify-start gap-2.5 px-2.5 text-sm font-normal',
		current && 'bg-line font-semibold',
	];
</script>

<template>
	<div class="flex min-h-full flex-col gap-1">
		<SidebarNav
			:items="filterNav.items"
			:label="t('vault.navLabel')"
			:is-current="(i) => i.href === key(filter)"
			@navigate="pick"
		>
			<template #header>
				<!-- Custom: the logo is no current page (one per route). -->
				<RouterLink
					v-slot="{ href, navigate }"
					:to="{ name: 'home' }"
					custom
				>
					<a
						:href="href"
						class="mb-2 flex h-9 items-center gap-2.5 px-2"
						@click="navigate"
					>
						<WvLogo :size="32" />
						<span class="text-base font-bold tracking-tight">{{
							t('app.name')
						}}</span>
					</a>
				</RouterLink>
			</template>
		</SidebarNav>
		<section class="flex flex-col gap-0.5">
			<h2
				class="flex h-7 items-center px-2.5 pt-2 text-xs font-semibold text-muted"
			>
				{{ t('vault.sectionVaults') }}
			</h2>
			<div
				v-for="group in groups"
				:key="group.id"
				:data-testid="`group-${group.id}`"
				class="flex flex-col gap-0.5"
			>
				<h3
					v-if="group.org"
					class="flex h-9 items-center gap-2.5 px-2.5 text-sm"
					:title="group.name"
				>
					<Building2
						class="size-4 shrink-0 text-muted"
						aria-hidden="true"
					/><span class="truncate">{{ group.name }}</span>
				</h3>
				<p
					v-if="group.org && waiting(group.org)"
					class="px-2.5 text-xs text-muted"
				>
					{{ waiting(group.org) }}
				</p>
				<RotationStatus
					v-if="group.org"
					:id="group.org.id"
					kind="org"
					:stale="!!group.org.orgKey?.stale"
					class="px-2.5"
				/>
				<template v-for="v in group.vaults" :key="v.id">
					<Button
						size="sm"
						variant="text"
						:leading-icon="
							v.icon ? undefined : group.org ? Vault : Lock
						"
						:class="[...row(isVault(v.id)), group.org && 'ps-7']"
						:title="v.name"
						:data-testid="`vault-${v.id}`"
						:aria-pressed="isVault(v.id)"
						@click="select({ kind: 'vault', value: v.id })"
						@dragover="over"
						@drop="drop($event, 'vault', v.id)"
						><img
							v-if="v.icon"
							:src="v.icon"
							alt=""
							class="size-5 shrink-0 rounded-[5px] object-cover"
						/><span class="min-w-0 truncate"
							>{{ v.name
							}}<template v-if="!rotating(v) && v.keyStale">
								({{ t('vault.rotationRecommended') }})</template
							></span
						></Button
					>
					<!-- Its own line under the name: in the truncated name the
					progress was cut off. -->
					<RotationStatus
						v-if="rotating(v)"
						:id="v.id"
						kind="vault"
						:rotating="!!v.rotating"
						:class="[
							group.org ? 'ps-[3.25rem]' : 'ps-[2.125rem]',
							'pe-2.5 text-xs text-muted',
						]"
					/>
				</template>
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
					variant="text"
					:leading-icon="Plus"
					:class="[...row(false), 'ps-7 text-muted']"
					:data-testid="`vault-new-${group.id}`"
					@click="act({ kind: 'createVault', orgId: group.id })"
					>{{ t('vault.newVault') }}</Button
				>
			</div>
		</section>
		<section
			v-for="group in emergencyGroups"
			:key="group.contactId"
			:data-testid="`emergency-group-${group.contactId}`"
			class="flex flex-col gap-0.5"
		>
			<h2
				class="truncate px-2.5 pt-2 text-xs font-semibold text-muted"
				:title="t('emergency.section', { name: group.ownerName })"
			>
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
				:title="v.name"
				class="flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm hover:bg-bg-2"
				><Vault
					class="size-4 shrink-0 text-muted"
					aria-hidden="true"
				/><span class="min-w-0 truncate">{{ v.name }}</span></RouterLink
			>
		</section>
		<section class="flex flex-col gap-0.5">
			<h2
				class="flex h-7 items-center px-2.5 pt-2 text-xs font-semibold text-muted"
			>
				{{ t('collections.title') }}
			</h2>
			<div
				v-for="group in collectionGroups"
				:key="group.id"
				:data-testid="`collections-${group.id}`"
				role="group"
				:aria-label="group.name"
				class="flex flex-col gap-0.5"
			>
				<h3 class="truncate px-2.5 pt-1 text-sm" :title="group.name">
					{{ group.name }}
				</h3>
				<Button
					v-for="c in group.entries"
					:key="c.id"
					size="sm"
					variant="text"
					:leading-icon="Library"
					:class="row(isCollection(c.id))"
					:title="c.def.name"
					:data-testid="`collection-${c.id}`"
					:aria-pressed="isCollection(c.id)"
					@click="
						select({
							kind: 'collection',
							scope: group.scope,
							id: c.id,
						})
					"
					><span class="min-w-0 truncate">{{
						c.def.name
					}}</span></Button
				>
				<div v-if="group.canEdit" class="flex flex-wrap gap-1 px-1">
					<Button
						size="sm"
						variant="text"
						:leading-icon="Plus"
						class="text-muted"
						:data-testid="`collection-new-${group.id}`"
						@click="
							act({
								kind: 'collection',
								action: 'new',
								scope: group.scope,
							})
						"
						>{{ t('collections.new') }}</Button
					>
					<template
						v-if="group.entries.some((c) => isCollection(c.id))"
					>
						<Button
							v-for="action in ['rename', 'delete'] as const"
							:key="action"
							size="sm"
							variant="text"
							:data-testid="`collection-${action}`"
							@click="
								act({
									kind: 'collection',
									action,
									scope: group.scope,
								})
							"
							>{{ t(`collections.${action}`) }}</Button
						>
					</template>
				</div>
			</div>
		</section>
		<section class="flex flex-col gap-0.5">
			<div class="flex h-7 items-center justify-between pt-2 ps-2.5">
				<h2 class="text-xs font-semibold text-muted">
					{{ t('vault.sectionFolders') }}
				</h2>
				<IconButton
					size="xs"
					variant="text"
					:icon="Plus"
					:label="t('organize.newFolder')"
					data-testid="folder-new"
					@click="act({ kind: 'folder', action: 'new' })"
				/>
			</div>
			<div
				v-if="filter.kind === 'folder'"
				class="flex flex-wrap gap-1 px-1"
			>
				<Button
					v-for="action in ['rename', 'move', 'delete'] as const"
					:key="action"
					size="sm"
					variant="text"
					:data-testid="`folder-${action}`"
					@click="act({ kind: 'folder', action })"
					>{{ t(`organize.${action}Folder`) }}</Button
				>
			</div>
			<Tree
				v-if="nodes.length"
				:items="nodes"
				:aria-label="t('vault.sectionFolders')"
				:selected-value="filter.kind === 'folder' ? [filter.value] : []"
				@update:selected-value="
					(ids: string[]) =>
						ids[0] && select({ kind: 'folder', value: ids[0] })
				"
			>
				<template #node="{ node }">
					<span
						:data-testid="`folder-drop-${node.id}`"
						class="flex min-w-0 items-center gap-2"
						:title="node.label"
						@dragover="over"
						@drop="drop($event, 'folder', node.id)"
						><FolderIcon
							class="size-4 shrink-0 text-muted"
							aria-hidden="true"
						/><span class="truncate">{{ node.label }}</span></span
					>
				</template>
			</Tree>
		</section>
		<SidebarNav
			class="mt-auto border-t border-line pt-2"
			:items="pageItems"
			:label="t('layout.pages')"
			:link-as="RouterLink"
			:is-current="currentPage"
		/>
	</div>
</template>
