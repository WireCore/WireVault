<script setup lang="ts">
	import {
		computed,
		ref,
		useTemplateRef,
		watch,
		type ComponentPublicInstance,
	} from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		RouterLink,
		useRoute,
		useRouter,
		type RouteLocationRaw,
	} from 'vue-router';
	import {
		Building2,
		ChevronRight,
		Folder as FolderIcon,
		KeyRound,
		Layers,
		Lock,
		Library,
		Plus,
		Send,
		Settings,
		ShieldCheck,
		Star,
		Trash2,
		Users,
		Vault,
	} from '@lucide/vue';
	import {
		Button,
		IconButton,
		SidebarNav,
		type SidebarNavItem,
	} from '@wirecore/wirelayer-vue';
	import WvLogo from '@wirevault/ui/Logo.vue';
	import type { VaultInfo } from '@wirevault/client/stores/items';
	import type { OrgInfo } from '@wirevault/client/stores/orgs';
	import {
		countIn,
		pathOf,
		placesPerVault,
	} from '@wirevault/client/lib/tree';
	import { canWrite, type Filter } from '../vault/model';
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
	import InfoButton from './InfoButton.vue';
	import { avatarIcon, lucideIcon } from '@wirevault/ui/icons';
	import { useNavAct, useNavStore, type NavAction } from './nav';
	import SidebarTree from './SidebarTree.vue';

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
	const vaults = computed(() => items.vaults);
	const orgs = computed(() =>
		orgStore.orgs.filter((o) => !orgStore.locked.includes(o.id))
	);
	// Chosen on another page: the vault opens with it.
	function select(next: Filter) {
		nav.filter = next;
		if (!onVault.value) void router.push({ name: 'home' });
	}
	const act = useNavAct();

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
		];
		return { items, filters };
	});

	// The pages below the vault: the everyday tools, the rest in two groups.
	// The settings are in the account menu.
	const pageItems = computed<SidebarNavItem[]>(() => [
		// Paths: routers without the page (tests) only warn.
		{ label: t('generatorPage.nav'), to: '/generator', icon: KeyRound },
		{ label: t('send.nav'), to: { name: 'sends' }, icon: Send },
		{
			label: t('layout.security'),
			icon: ShieldCheck,
			children: [
				{ label: t('health.nav'), to: { name: 'health' } },
				{ label: t('duplicates.nav'), to: '/duplicates' },
				{ label: t('emergency.nav'), to: '/emergency' },
			],
		},
		{
			label: t('layout.manage'),
			icon: Settings,
			children: [
				{ label: t('orgs.nav'), to: '/orgs' },
				{ label: t('transfer.nav'), to: { name: 'transfer' } },
				...(admin.value
					? [{ label: t('layout.instance'), to: { name: 'admin' } }]
					: []),
			],
		},
	]);
	// The page or one below it (`/orgs/:id` under Organisations).
	function currentPage(item: SidebarNavItem) {
		if (!item.to) return false;
		const path = router.resolve(item.to as RouteLocationRaw).path;
		return route.path === path || route.path.startsWith(`${path}/`);
	}

	// SidebarNav opens the group of the current page only when it is first
	// shown: start it over if the page lies in a closed one.
	const pagesNav = useTemplateRef<ComponentPublicInstance>('pagesNav');
	const pagesKey = ref(0);
	watch(
		() => route.path,
		() => {
			const nav = pagesNav.value?.$el as Element | undefined;
			if (nav?.querySelector('[data-state=closed] [aria-current=page]'))
				pagesKey.value++;
		},
		{ flush: 'post' }
	);

	// What the list shows per vault and folder, in one go: never per row.
	const live = computed(() =>
		[...items.items.values()].filter((e) => !e.deletedAt)
	);
	const counts = computed(() => {
		const places = placesPerVault(live.value, items.orgMetas);
		return new Map(
			vaults.value.map((v) => {
				const placed = places.get(v.id) ?? [];
				return [
					v.id,
					{ all: placed.length, folders: countIn(v.folders, placed) },
				];
			})
		);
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
	const isOrg = (id: string) =>
		filter.value.kind === 'org' && filter.value.value === id;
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
				nodes: data.collectionNodes(g.scope),
				canEdit: g.ready && data.canEdit(g.scope),
			}))
			.filter((g) => g.nodes.length || g.canEdit)
			.map((g) => ({
				...g,
				counts: countIn(
					g.nodes,
					live.value.map(
						({ id }) =>
							(g.id === 'user'
								? items.metas
								: items.orgMetas
							).get(id)?.collections ?? []
					)
				),
				// Its entries can be assigned: own ones always, an org's with
				// write right on one of its vaults (the bulk bar checks each).
				droppable:
					g.id === 'user' ||
					vaults.value.some(
						(v) => v.orgId === g.id && canWrite(vaults.value, v.id)
					),
			}))
	);

	// The chosen node is in view: what lies above it opens.
	const above = computed(() => {
		const f = filter.value;
		const parents = (nodes: Parameters<typeof pathOf>[1], id: string) =>
			pathOf(id, nodes)
				.slice(0, -1)
				.map((n) => n.id);
		if (f.kind === 'folder') {
			const v = vaults.value.find((x) => x.id === f.vaultId);
			return { tree: f.vaultId, ids: parents(v?.folders ?? [], f.value) };
		}
		return f.kind === 'collection'
			? {
					tree: f.scope.kind === 'org' ? f.scope.orgId : 'user',
					ids: parents(data.collectionNodes(f.scope), f.id),
				}
			: null;
	});
	watch(
		() => JSON.stringify([above.value, filter.value]),
		() => {
			if (!above.value) return;
			nav.reveal(above.value.tree, above.value.ids);
			if (filter.value.kind === 'folder')
				nav.reveal('vaults', [above.value.tree]);
		},
		{ immediate: true }
	);
	const isOpen = (vaultId: string) => !!nav.open.vaults?.includes(vaultId);
	const toggleVault = (id: string) =>
		(nav.open.vaults = isOpen(id)
			? nav.open.vaults.filter((v) => v !== id)
			: [...(nav.open.vaults ?? []), id]);

	// Entries of the list dragged onto a vault, folder or collection the user
	// may write to (the bulk bar skips what it does not take).
	function over(event: DragEvent, allowed: boolean) {
		if (!allowed || !event.dataTransfer?.types.includes(DRAG_TYPE)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = 'move';
	}
	function drop(
		event: DragEvent,
		allowed: boolean,
		target: Extract<NavAction, { kind: 'drop' }>['target']
	) {
		const ids = allowed ? droppedIds(event) : [];
		if (!ids.length) return;
		event.preventDefault();
		// Moving items never waits for another page: only the vault page's
		// own list can be dropped here.
		if (onVault.value) nav.request({ kind: 'drop', target, ids });
	}

	const pick = (item: SidebarNavItem, event: MouseEvent) => {
		event.preventDefault();
		const f = item.href && filterNav.value.filters.get(item.href);
		if (f) select(f);
	};
	// A row of the sidebar: a text button like the SidebarNav's links.
	const row = (current: boolean) => [
		'h-9 w-full justify-start gap-2.5 px-2.5 text-sm font-normal',
		current
			? 'bg-line font-semibold'
			: 'transition-colors hover:bg-line/60',
	];
	// The same hover for the links of a SidebarNav (not its logo).
	const links =
		'[&_li_a:not([aria-current=page])]:transition-colors [&_li_a:not([aria-current=page])]:hover:bg-line/60 [&_li_li_a]:ps-9.5';
</script>

<template>
	<div class="flex min-h-full flex-col gap-1">
		<SidebarNav
			:class="links"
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
			<div class="flex h-7 items-center gap-1 px-2.5 pt-2">
				<h2 class="text-xs font-semibold text-muted">
					{{ t('vault.sectionVaults') }}
				</h2>
			</div>
			<div
				v-for="group in groups"
				:key="group.id"
				:data-testid="`group-${group.id}`"
				class="flex flex-col gap-0.5"
			>
				<!-- The org: all its vaults together. -->
				<h3 v-if="group.org">
					<Button
						size="sm"
						variant="text"
						:leading-icon="Building2"
						:class="row(isOrg(group.id))"
						:title="group.name"
						:data-testid="`filter-org-${group.id}`"
						:aria-pressed="isOrg(group.id)"
						@click="select({ kind: 'org', value: group.id })"
						><span class="min-w-0 truncate">{{
							group.name
						}}</span></Button
					>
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
					<div class="relative">
						<Button
							size="sm"
							variant="text"
							:leading-icon="
								avatarIcon(v.icon ?? undefined).src
									? undefined
									: (lucideIcon(v.icon) ??
										(group.org ? Vault : Lock))
							"
							:class="[
								...row(isVault(v.id)),
								group.org && 'ps-7',
							]"
							:title="v.name"
							:data-testid="`vault-${v.id}`"
							:aria-pressed="isVault(v.id)"
							@click="select({ kind: 'vault', value: v.id })"
							@dragover="over($event, canWrite(vaults, v.id))"
							@drop="
								drop($event, canWrite(vaults, v.id), {
									kind: 'vault',
									id: v.id,
								})
							"
							><img
								v-if="avatarIcon(v.icon ?? undefined).src"
								:src="v.icon!"
								alt=""
								class="size-5 shrink-0 rounded-[5px] object-cover"
							/><span
								class="min-w-0 truncate"
								:class="{
									'me-7': !group.org && v.folders.length,
								}"
								>{{ v.name
								}}<template v-if="!rotating(v) && v.keyStale">
									({{
										t('vault.rotationRecommended')
									}})</template
								></span
							><span
								v-if="counts.get(v.id)?.all"
								class="ms-auto shrink-0 text-xs font-normal text-muted tabular-nums"
								>{{ counts.get(v.id)?.all }}</span
							></Button
						>
						<!-- In the indent of an org's vault; a private one is
						in line with the orgs, its chevron before the count. -->
						<IconButton
							v-if="v.folders.length"
							size="xs"
							variant="text"
							:icon="ChevronRight"
							:label="t('vault.openFolders', { name: v.name })"
							class="absolute top-1/2 size-6 -translate-y-1/2 text-muted transition-transform aria-expanded:rotate-90"
							:class="group.org ? 'start-0.5' : 'end-9'"
							:data-testid="`vault-open-${v.id}`"
							:aria-expanded="isOpen(v.id)"
							@click="toggleVault(v.id)"
						/>
					</div>
					<!-- Its own line under the name: in the truncated name the
					progress was cut off. -->
					<RotationStatus
						v-if="rotating(v)"
						:id="v.id"
						kind="vault"
						:rotating="!!v.rotating"
						class="pe-2.5 text-xs text-muted"
						:class="group.org ? 'ps-[3.25rem]' : 'ps-[2.125rem]'"
					/>
					<SidebarTree
						v-if="v.folders.length && isOpen(v.id)"
						:tree="v.id"
						:nodes="v.folders"
						:label="t('vault.openFolders', { name: v.name })"
						:icon="FolderIcon"
						kind="folder"
						:class="group.org ? '[--inset:24px]' : '[--inset:6px]'"
						:counts="counts.get(v.id)!.folders"
						:selected="
							filter.kind === 'folder' && filter.vaultId === v.id
								? filter.value
								: undefined
						"
						@select="
							select({
								kind: 'folder',
								vaultId: v.id,
								value: $event,
							})
						"
						@over="over($event, canWrite(vaults, v.id))"
						@drop="
							(event, id) =>
								drop(event, canWrite(vaults, v.id), {
									kind: 'folder',
									vaultId: v.id,
									id,
								})
						"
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
				class="flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors hover:bg-line/60"
				><Vault
					class="size-4 shrink-0 text-muted"
					aria-hidden="true"
				/><span class="min-w-0 truncate">{{ v.name }}</span></RouterLink
			>
		</section>
		<section class="flex flex-col gap-0.5">
			<div class="flex h-7 items-center gap-1 px-2.5 pt-2">
				<h2 class="text-xs font-semibold text-muted">
					{{ t('collections.title') }}
				</h2>
				<InfoButton
					:title="
						t('layout.whatAre', { name: t('collections.title') })
					"
					:text="t('collections.info')"
					data-testid="collections-info"
				/>
			</div>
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
				<SidebarTree
					v-if="group.nodes.length"
					:tree="group.id"
					:nodes="group.nodes"
					:label="group.name"
					:icon="Library"
					kind="collection"
					class="[--inset:4px]"
					:counts="group.counts"
					:selected="
						filter.kind === 'collection' ? filter.id : undefined
					"
					@select="
						select({
							kind: 'collection',
							scope: group.scope,
							id: $event,
						})
					"
					@over="over($event, group.droppable)"
					@drop="
						(event, id) =>
							drop(event, group.droppable, {
								kind: 'collection',
								id,
							})
					"
				/>
				<Button
					v-if="group.canEdit"
					size="sm"
					variant="text"
					:leading-icon="Plus"
					:class="[...row(false), 'ps-7 text-muted']"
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
			</div>
		</section>
		<SidebarNav
			ref="pagesNav"
			:key="pagesKey"
			class="mt-auto border-t border-line pt-2"
			:class="links"
			:items="pageItems"
			:label="t('layout.pages')"
			:link-as="RouterLink"
			:is-current="currentPage"
		/>
	</div>
</template>
