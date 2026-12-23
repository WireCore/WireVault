<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
	import {
		findDuplicates,
		mergeDuplicates,
		type DuplicateGroup,
		type MergeChange,
	} from '@wirevault/client/lib/duplicates';
	import { uuidv7 } from '@wirevault/client/lib/uuid';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { useTypeLabels } from '@wirevault/ui/itemTypes';
	import ItemFields from '@wirevault/ui/ItemFields.vue';
	import FieldView from '../components/vault/FieldView.vue';
	import { canWrite, subtitle } from '../components/vault/model';

	const { t } = useI18n();
	const items = useItemsStore();
	const errorText = useErrorText();
	const loadFailed = ref(false);

	onMounted(async () => {
		// Opened directly (reload): the items are not decrypted yet.
		if (items.vaults.length) return;
		try {
			await items.load();
		} catch {
			loadFailed.value = true;
		}
	});

	// Live items of vaults the user writes, not shared with them.
	const groups = computed(() =>
		findDuplicates(
			[...items.items.values()].filter(
				(e) =>
					!e.deletedAt &&
					!items.shared.has(e.id) &&
					canWrite(items.vaults, e.vaultId)
			)
		)
	);
	const keyOf = (g: DuplicateGroup) => g.ids.join(',');
	const entry = (id: string) => items.items.get(id);
	const vaultName = (id: string) =>
		items.vaults.find((v) => v.id === id)?.name ?? '';
	const titleOf = (e?: DecryptedItem) => e?.item.title || t('vault.untitled');

	// Per group: the item that stays and the ones merged into it (all by
	// default); the most recently changed item stays unless chosen.
	const keepers = ref(new Map<string, string>());
	const skipped = ref(new Map<string, Set<string>>());
	const keeperOf = (g: DuplicateGroup) => {
		const chosen = keepers.value.get(keyOf(g));
		if (chosen && g.ids.includes(chosen)) return chosen;
		return [...g.ids].sort((a, b) =>
			(entry(b)?.updatedAt ?? '').localeCompare(entry(a)?.updatedAt ?? '')
		)[0];
	};
	const othersOf = (g: DuplicateGroup) =>
		g.ids.filter(
			(id) => id !== keeperOf(g) && !skipped.value.get(keyOf(g))?.has(id)
		);
	function toggle(g: DuplicateGroup, id: string, on: boolean) {
		const set = new Set(skipped.value.get(keyOf(g)));
		if (on) set.delete(id);
		else set.add(id);
		skipped.value.set(keyOf(g), set);
		preview.value = null;
	}
	function keep(g: DuplicateGroup, id: string) {
		keepers.value.set(keyOf(g), id);
		preview.value = null;
	}

	// Field labels of any item: the type labels of the item asked about (the
	// computed template follows `labelFor` at once).
	const labelFor = ref<DecryptedItem | null>(null);
	const labels = useTypeLabels(
		() => labelFor.value?.item.type ?? '',
		() => labelFor.value?.vaultId ?? ''
	);
	const labelOf = (e: DecryptedItem, f: FieldJs) => {
		labelFor.value = e;
		return labels.fieldLabel(f);
	};

	// The merge as it will be saved, made when the preview opens.
	const preview = ref<{
		key: string;
		keeper: DecryptedItem;
		others: DecryptedItem[];
		item: ItemJs;
		changes: MergeChange[];
	} | null>(null);
	const error = ref('');
	const merged = ref<{ id: string; failed: number } | null>(null);
	const busy = ref(false);

	function openPreview(g: DuplicateGroup) {
		error.value = '';
		merged.value = null;
		const keeper = entry(keeperOf(g));
		const others = othersOf(g).flatMap((id) => entry(id) ?? []);
		if (!keeper || !others.length) return;
		const byItem = new Map(others.map((o) => [o.item, o]));
		const result = mergeDuplicates(
			keeper.item,
			others.map((o) => o.item),
			{
				newId: uuidv7,
				labelOf: (item, f) => labelOf(byItem.get(item)!, f),
				sectionLabel: (title) =>
					t('duplicates.mergedFrom', {
						title: title || t('vault.untitled'),
					}),
			}
		);
		preview.value = { key: keyOf(g), keeper, others, ...result };
	}
	const previewEntry = computed(
		() =>
			preview.value && {
				...preview.value.keeper,
				item: preview.value.item,
			}
	);
	// Attachments are not copied: they stay with their item in the trash.
	const withAttachments = computed(
		() =>
			preview.value?.others.filter(
				(o) => items.attachments.get(o.id)?.length
			) ?? []
	);

	/// Saves the merge on the keeper (a newer version on the server is merged
	/// field by field, the old one goes into the history), then trashes the
	/// others. Nothing is trashed if the save fails.
	async function merge() {
		const p = preview.value;
		if (!p) return;
		busy.value = true;
		error.value = '';
		try {
			await items.save({ ...p.keeper, item: p.item }, p.keeper.item);
		} catch (e) {
			error.value = errorText(e);
			busy.value = false;
			return;
		}
		let failed = 0;
		for (const o of p.others)
			try {
				await items.trash(o.id);
			} catch {
				failed++;
			}
		busy.value = false;
		preview.value = null;
		merged.value = { id: p.keeper.id, failed };
	}
</script>

<template>
	<main class="mx-auto flex max-w-3xl flex-col gap-6 p-6">
		<header class="flex flex-col gap-1">
			<h1 class="text-xl font-semibold">{{ t('duplicates.title') }}</h1>
			<p>{{ t('duplicates.subtitle') }}</p>
			<RouterLink :to="{ name: 'home' }">{{
				t('health.back')
			}}</RouterLink>
		</header>
		<Alert v-if="loadFailed" status="danger">{{
			t('vault.loadFailed')
		}}</Alert>
		<Alert
			v-if="merged"
			:status="merged.failed ? 'warn' : 'success'"
			role="status"
			data-testid="duplicates-merged"
		>
			{{
				merged.failed
					? t('duplicates.mergedPartial', { n: merged.failed })
					: t('duplicates.mergedDone')
			}}
			<RouterLink :to="{ name: 'item', params: { id: merged.id } }">{{
				t('duplicates.open')
			}}</RouterLink>
		</Alert>
		<p v-if="!groups.length" data-testid="duplicates-none">
			{{ t('duplicates.none') }}
		</p>
		<section
			v-for="g in groups"
			:key="keyOf(g)"
			class="flex flex-col gap-3 rounded border p-4"
			data-testid="duplicate-group"
			:aria-label="
				g.reasons.map((r) => t(`duplicates.reason.${r}`)).join(', ')
			"
		>
			<p class="text-sm">
				{{
					g.reasons.map((r) => t(`duplicates.reason.${r}`)).join(', ')
				}}
				· {{ vaultName(g.vaultId) }}
			</p>
			<fieldset class="flex flex-col gap-2">
				<legend class="text-sm font-medium">
					{{ t('duplicates.keep') }}
				</legend>
				<div
					v-for="id in g.ids"
					:key="id"
					class="flex flex-wrap items-center gap-3"
				>
					<label class="flex items-center gap-2">
						<input
							type="radio"
							:name="`keep-${keyOf(g)}`"
							data-testid="duplicate-keep"
							:checked="keeperOf(g) === id"
							@change="keep(g, id)"
						/>
						<span data-testid="duplicate-title">{{
							titleOf(entry(id))
						}}</span>
						<span class="text-sm">{{
							entry(id) ? subtitle(entry(id)!.item) : ''
						}}</span>
					</label>
					<label
						v-if="keeperOf(g) !== id"
						class="flex items-center gap-2 text-sm"
					>
						<input
							type="checkbox"
							data-testid="duplicate-include"
							:checked="!skipped.get(keyOf(g))?.has(id)"
							@change="
								toggle(
									g,
									id,
									($event.target as HTMLInputElement).checked
								)
							"
						/>
						{{ t('duplicates.include') }}
					</label>
				</div>
			</fieldset>
			<div>
				<Button
					variant="secondary"
					data-testid="duplicate-preview"
					:disabled="!othersOf(g).length"
					@click="openPreview(g)"
					>{{ t('duplicates.preview') }}</Button
				>
			</div>
			<div
				v-if="preview?.key === keyOf(g) && previewEntry"
				class="flex flex-col gap-3"
				data-testid="duplicate-merge-preview"
			>
				<h2 class="font-semibold">
					{{
						t('duplicates.previewTitle', {
							title: titleOf(preview.keeper),
						})
					}}
				</h2>
				<p>
					{{
						t(
							'duplicates.trashed',
							{
								titles: preview.others
									.map((o) =>
										t('duplicates.quoted', {
											title: titleOf(o),
										})
									)
									.join(', '),
							},
							preview.others.length
						)
					}}
				</p>
				<ul
					v-if="preview.changes.length"
					class="list-disc pl-6 text-sm"
				>
					<li
						v-for="(c, i) in preview.changes"
						:key="i"
						data-testid="duplicate-change"
					>
						{{
							t(`duplicates.change.${c.kind}`, {
								label: c.label,
								title: titleOf(preview.others[c.from]),
							})
						}}
					</li>
				</ul>
				<p v-else>{{ t('duplicates.nothingNew') }}</p>
				<Alert
					v-if="withAttachments.length"
					status="info"
					data-testid="duplicate-attachments"
					>{{
						t('duplicates.attachments', {
							titles: withAttachments
								.map((o) =>
									t('duplicates.quoted', {
										title: titleOf(o),
									})
								)
								.join(', '),
						})
					}}</Alert
				>
				<ItemFields :entry="previewEntry">
					<template #field="{ field, label }">
						<FieldView
							:field="field"
							:label="label"
							:title="preview.item.title"
						/>
					</template>
				</ItemFields>
				<Alert
					v-if="error"
					status="danger"
					data-testid="duplicate-error"
					>{{ error }}</Alert
				>
				<div class="flex gap-2">
					<Button
						data-testid="duplicate-merge"
						:disabled="busy"
						@click="merge"
						>{{ t('duplicates.merge') }}</Button
					>
					<Button
						variant="secondary"
						:disabled="busy"
						@click="preview = null"
						>{{ t('organize.cancel') }}</Button
					>
				</div>
			</div>
		</section>
	</main>
</template>
