<script setup lang="ts">
	import { computed, nextTick, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		FolderInput,
		Library,
		Star,
		StarOff,
		Trash2,
		Vault,
	} from '@lucide/vue';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		Field,
		NativeSelect,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import { pathOptions } from '@wirevault/client/lib/tree';
	import { listItemGrants } from '@wirevault/client/lib/vaultApi';
	import { useDataStore } from '@wirevault/client/stores/data';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { canWrite } from './model';

	/// What the picked entries can get at once (also by drag and drop onto
	/// the sidebar): a folder (also of another vault), another vault, the
	/// favourites, a collection, the trash. Each goes item by item through the
	/// store; entries an action does not apply to (shared with me, read only,
	/// another org) are skipped.
	export type BulkAction =
		| { kind: 'folder'; vaultId: string; folderId: string | null }
		| { kind: 'vault'; vaultId: string }
		| { kind: 'favorite'; on: boolean }
		| { kind: 'collection'; id: string; on: boolean }
		| { kind: 'trash' };

	const props = defineProps<{ ids: string[] }>();
	const { t } = useI18n();
	const items = useItemsStore();
	const data = useDataStore();
	const orgs = useOrgsStore();
	const errorText = useErrorText();
	const busy = ref(false);
	const result = ref<{
		done: number;
		failed: number;
		skipped: number;
		error: string;
	} | null>(null);
	// The action whose target is being chosen in the dialog.
	type Choice = 'folder' | 'vault' | 'collection';
	const asking = ref<Choice>('folder');
	const open = ref(false);
	const target = ref('');

	const own = (e: DecryptedItem) => !items.shared.has(e.id);
	const writable = (e: DecryptedItem) =>
		own(e) && canWrite(items.vaults, e.vaultId);
	const orgOf = (vaultId: string) =>
		items.vaults.find((v) => v.id === vaultId)?.orgId ?? null;

	// The one vault all of them lie in, if its folders can be used.
	const folderVault = computed(() => {
		const list = props.ids.flatMap((id) => items.items.get(id) ?? []);
		const vaultId = list[0]?.vaultId;
		return list.every((e) => e.vaultId === vaultId && writable(e))
			? items.vaults.find((v) => v.id === vaultId && v.folders.length)
			: undefined;
	});
	const folders = computed(() => [
		{ value: '-', label: t('organize.noFolder') },
		...pathOptions(folderVault.value?.folders ?? []),
	]);
	const vaults = computed(() =>
		items.vaults
			.filter((v) => canWrite(items.vaults, v.id))
			.map((v) => ({ value: v.id, label: v.name }))
	);
	// Own collections, then those of each org; `org` null for the own.
	const collections = computed(() =>
		[
			{ org: null as string | null, name: t('collections.personal') },
			...orgs.orgs.map((o) => ({
				org: o.id,
				name: o.name,
			})),
		].flatMap(({ org, name }) =>
			pathOptions(
				data.collectionNodes(
					org ? { kind: 'org', orgId: org } : { kind: 'user' }
				)
			).map((c) => ({ ...c, label: `${name}: ${c.label}`, org }))
		)
	);

	/// A move that changes the owner (another org, or between an org and
	/// the private area) deletes the item grants and org collection
	/// assignments for good: asked first, with what goes. Grants are listed
	/// where the vault is managed here; elsewhere they cannot be seen.
	async function confirmMove(targets: DecryptedItem[], vaultId: string) {
		const leaving = targets.filter(
			(e) => orgOf(e.vaultId) !== orgOf(vaultId)
		);
		let shares = 0;
		let unseen = 0;
		for (const e of leaving) {
			const managed =
				items.vaults.find((v) => v.id === e.vaultId)?.role === 'manage';
			try {
				if (!managed) throw new Error('NOT_MANAGED');
				shares += (
					await useVaultStore().withProof(() => listItemGrants(e.id))
				).length;
			} catch {
				unseen++;
			}
		}
		const collections = leaving.filter(
			(e) => items.orgMetas.get(e.id)?.collections.length
		).length;
		if (!shares && !collections && !unseen) return true;
		return confirm({
			title: t(
				'bulk.moveLossTitle',
				{ n: leaving.length },
				leaving.length
			),
			description: [
				t('bulk.moveLoss', { shares, collections }),
				unseen ? t('bulk.moveLossUnseen', { n: unseen }, unseen) : '',
			]
				.filter(Boolean)
				.join(' '),
			confirmLabel: t('bulk.vault'),
			cancelLabel: t('organize.cancel'),
			status: 'danger',
		});
	}

	async function apply(action: BulkAction, ids = props.ids) {
		const list = ids.flatMap((id) => items.items.get(id) ?? []);
		const collectionOrg = collections.value.find(
			(c) => action.kind === 'collection' && c.value === action.id
		)?.org;
		const applies = (e: DecryptedItem) => {
			switch (action.kind) {
				case 'favorite':
					return own(e);
				case 'folder':
					return (
						writable(e) &&
						!e.deletedAt &&
						canWrite(items.vaults, action.vaultId)
					);
				case 'collection':
					return collectionOrg
						? writable(e) && orgOf(e.vaultId) === collectionOrg
						: own(e);
				case 'vault':
					return (
						writable(e) &&
						!e.deletedAt &&
						e.vaultId !== action.vaultId &&
						canWrite(items.vaults, action.vaultId)
					);
				case 'trash':
					return writable(e) && !e.deletedAt;
			}
		};
		const run = (e: DecryptedItem) => {
			switch (action.kind) {
				case 'folder':
					return e.vaultId === action.vaultId
						? items.placeItem(e.id, action.folderId)
						: items.moveToVault(
								e.id,
								action.vaultId,
								action.folderId
							);
				case 'favorite':
					return items.setMeta(e.id, { favorite: action.on });
				case 'collection':
					return items.setCollection(e.id, action.id, action.on);
				case 'vault':
					return items.moveToVault(e.id, action.vaultId);
				case 'trash':
					return items.trash(e.id);
			}
		};
		const targets = list.filter(applies);
		busy.value = true;
		result.value = null;
		if (
			(action.kind === 'vault' || action.kind === 'folder') &&
			!(await confirmMove(targets, action.vaultId))
		) {
			busy.value = false;
			return;
		}
		let failed = 0;
		let error = '';
		// One after the other: the store's meta queue and the server's locks
		// would serialise them anyway.
		for (const e of targets)
			try {
				await run(e);
			} catch (err) {
				failed++;
				error ||= errorText(err);
			}
		busy.value = false;
		result.value = {
			done: targets.length - failed,
			failed,
			skipped: list.length - targets.length,
			error,
		};
	}
	defineExpose({ apply });

	const choices = computed(
		() =>
			({
				folder: {
					title: t('bulk.folder'),
					label: t('organize.folder'),
					items: folders.value,
				},
				vault: {
					title: t('bulk.vault'),
					label: t('editor.vault'),
					items: vaults.value,
				},
				collection: {
					title: t('collections.assign'),
					label: t('bulk.collection'),
					items: collections.value,
				},
			})[asking.value]
	);
	function ask(what: Choice) {
		asking.value = what;
		target.value = '';
		open.value = true;
	}
	// `on`: into the collection or out of it.
	async function choose(on = true) {
		const id = target.value;
		const inVault = folderVault.value?.id;
		if (!id) return;
		// Closed first: a move may ask for more in a dialog of its own.
		open.value = false;
		await nextTick();
		if (asking.value === 'vault')
			await apply({ kind: 'vault', vaultId: id });
		else if (asking.value === 'collection')
			await apply({ kind: 'collection', id, on });
		else if (inVault)
			await apply({
				kind: 'folder',
				vaultId: inVault,
				folderId: id === '-' ? null : id,
			});
	}
</script>

<template>
	<div class="flex flex-col gap-2" data-testid="bulk">
		<!-- Always there, so a screen reader announces every change. -->
		<p role="status" class="text-sm" data-testid="bulk-count">
			{{
				ids.length ? t('bulk.count', { n: ids.length }, ids.length) : ''
			}}
		</p>
		<div
			v-if="ids.length"
			role="toolbar"
			:aria-label="t('bulk.label')"
			class="flex flex-wrap items-center gap-2"
		>
			<Button
				v-if="folderVault"
				variant="secondary"
				size="sm"
				:leading-icon="FolderInput"
				data-testid="bulk-folder"
				:disabled="busy"
				:title="t('bulk.folder')"
				@click="ask('folder')"
				>{{ t('bulk.toFolder') }}</Button
			>
			<Button
				v-if="vaults.length > 1"
				variant="secondary"
				size="sm"
				:leading-icon="Vault"
				data-testid="bulk-vault"
				:disabled="busy"
				:title="t('bulk.vault')"
				@click="ask('vault')"
				>{{ t('bulk.toVault') }}</Button
			>
			<Button
				v-if="collections.length"
				variant="secondary"
				size="sm"
				:leading-icon="Library"
				data-testid="bulk-collection"
				:disabled="busy"
				:title="t('collections.assign')"
				@click="ask('collection')"
				>{{ t('bulk.collections') }}</Button
			>
			<Button
				variant="secondary"
				size="sm"
				:leading-icon="Star"
				data-testid="bulk-favorite"
				:disabled="busy"
				@click="apply({ kind: 'favorite', on: true })"
				>{{ t('bulk.favorite') }}</Button
			>
			<Button
				variant="secondary"
				size="sm"
				:leading-icon="StarOff"
				data-testid="bulk-unfavorite"
				:disabled="busy"
				@click="apply({ kind: 'favorite', on: false })"
				>{{ t('bulk.unfavorite') }}</Button
			>
			<Button
				variant="secondary"
				size="sm"
				:leading-icon="Trash2"
				data-testid="bulk-trash"
				:disabled="busy"
				@click="apply({ kind: 'trash' })"
				>{{ t('organize.moveToTrash') }}</Button
			>
		</div>
		<Alert
			v-if="result && (result.failed || result.skipped)"
			:status="result.failed ? 'danger' : 'info'"
			data-testid="bulk-result"
		>
			<p v-if="result.failed">
				{{
					t('bulk.failed', {
						failed: result.failed,
						total: result.failed + result.done,
					})
				}}
				{{ result.error }}
			</p>
			<p v-if="result.skipped">
				{{ t('bulk.skipped', { n: result.skipped }, result.skipped) }}
			</p>
		</Alert>
		<Dialog v-model:open="open">
			<DialogContent :title="choices.title">
				<Field :label="choices.label">
					<NativeSelect
						v-model="target"
						data-testid="bulk-target"
						:items="choices.items"
						:placeholder="t('bulk.choose')"
					/>
				</Field>
				<template #footer>
					<template v-if="asking === 'collection'">
						<Button
							variant="secondary"
							data-testid="bulk-collection-remove"
							:disabled="!target"
							@click="choose(false)"
							>{{ t('bulk.collectionRemove') }}</Button
						>
						<Button
							data-testid="bulk-collection-add"
							:disabled="!target"
							@click="choose()"
							>{{ t('bulk.collectionAdd') }}</Button
						>
					</template>
					<template v-else>
						<Button variant="secondary" @click="open = false">{{
							t('organize.cancel')
						}}</Button>
						<Button
							data-testid="bulk-confirm"
							:disabled="!target"
							@click="choose()"
							>{{ t('organize.move') }}</Button
						>
					</template>
				</template>
			</DialogContent>
		</Dialog>
	</div>
</template>
