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
	import AppFrame from '../components/layout/AppFrame.vue';
	import SettingsCard from '../components/settings/SettingsCard.vue';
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
		group: DuplicateGroup;
		keeper: DecryptedItem;
		others: DecryptedItem[];
		item: ItemJs;
		changes: MergeChange[];
	} | null>(null);
	const error = ref('');
	// The items changed after the preview was made: it was made again.
	const stale = ref(false);
	const merged = ref<{
		id: string;
		failed: number;
		conflicts: string;
	} | null>(null);
	const busy = ref(false);

	function openPreview(g: DuplicateGroup) {
		error.value = '';
		stale.value = false;
		merged.value = null;
		const keeper = entry(keeperOf(g));
		const others = othersOf(g).flatMap((id) => {
			const e = entry(id);
			return e && !e.deletedAt ? [e] : [];
		});
		if (!keeper || keeper.deletedAt || !others.length) {
			preview.value = null;
			return;
		}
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
		preview.value = { group: g, keeper, others, ...result };
	}
	const previewEntry = computed(
		() =>
			preview.value && {
				...preview.value.keeper,
				item: preview.value.item,
			}
	);
	// What the merge does not carry over: it stays only on the item in the
	// trash (restoring it brings it back).
	const ITEM_KEYS = ['type', 'templateVersion', 'title', 'sections'];
	const staysBehind = computed(() => {
		const p = preview.value;
		if (!p) return [];
		return p.others.flatMap((o) => {
			const meta = items.metas.get(o.id);
			const parts = [
				o.item.title !== p.keeper.item.title && 'title',
				items.attachments.get(o.id)?.length && 'attachments',
				meta?.tags.length && 'tags',
				meta?.folderId && 'folder',
				meta?.favorite && 'favorite',
				(meta?.collections.length ||
					items.orgMetas.get(o.id)?.collections.length) &&
					'collections',
				Object.keys(o.item).some((k) => !ITEM_KEYS.includes(k)) &&
					'extra',
			].filter((x): x is string => typeof x === 'string');
			return parts.length
				? [
						{
							title: titleOf(o),
							parts: parts
								.map((x) => t(`duplicates.stays.${x}`))
								.join(', '),
						},
					]
				: [];
		});
	});

	/// Saves the merge on the keeper (a newer version on the server is merged
	/// field by field, the old one goes into the history), then trashes the
	/// others. Nothing is trashed if the save fails. If any of the items
	/// changed since the preview, the preview is made again instead.
	async function merge() {
		const p = preview.value;
		if (!p) return;
		const changed = [p.keeper, ...p.others].some((e) => {
			const now = entry(e.id);
			return now?.revision !== e.revision || !!now.deletedAt;
		});
		if (changed) {
			openPreview(p.group);
			stale.value = true;
			return;
		}
		busy.value = true;
		error.value = '';
		let conflicts: string[];
		try {
			const saved = await items.save(
				{ ...p.keeper, item: p.item },
				p.keeper.item
			);
			conflicts = saved.conflicts ?? [];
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
		// Changed on both sides meanwhile: said as the editor says it.
		const field = (id: string) =>
			p.item.sections.flatMap((s) => s.fields).find((f) => f.id === id);
		merged.value = {
			id: p.keeper.id,
			failed,
			conflicts: conflicts
				.map((id) => {
					const f = field(id);
					return f ? labelOf(p.keeper, f) : id;
				})
				.join(', '),
		};
	}
</script>

<template>
	<AppFrame>
		<div class="mx-auto flex w-full max-w-4xl flex-col gap-5">
			<header class="flex flex-col gap-1">
				<h1 class="m-0 text-[26px] font-semibold tracking-tight">
					{{ t('duplicates.title') }}
				</h1>
				<p class="m-0 max-w-2xl text-muted">
					{{ t('duplicates.subtitle') }}
				</p>
			</header>
			<Alert v-if="loadFailed" status="danger">{{
				t('vault.loadFailed')
			}}</Alert>
			<Alert
				v-if="merged"
				:status="merged.failed || merged.conflicts ? 'warn' : 'success'"
				role="status"
				data-testid="duplicates-merged"
			>
				{{
					merged.failed
						? t('duplicates.mergedPartial', { n: merged.failed })
						: t('duplicates.mergedDone')
				}}
				<template v-if="merged.conflicts">
					{{ t('editor.conflictBody', { fields: merged.conflicts }) }}
				</template>
				<RouterLink :to="{ name: 'item', params: { id: merged.id } }">{{
					t('duplicates.open')
				}}</RouterLink>
			</Alert>
			<p v-if="!groups.length" data-testid="duplicates-none">
				{{ t('duplicates.none') }}
			</p>
			<SettingsCard
				v-for="g in groups"
				:key="keyOf(g)"
				data-testid="duplicate-group"
				:aria-label="
					g.reasons.map((r) => t(`duplicates.reason.${r}`)).join(', ')
				"
			>
				<p class="text-sm">
					{{
						g.reasons
							.map((r) => t(`duplicates.reason.${r}`))
							.join(', ')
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
										($event.target as HTMLInputElement)
											.checked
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
				<Alert
					v-if="stale && preview && keyOf(preview.group) === keyOf(g)"
					status="warn"
					data-testid="duplicate-stale"
					>{{ t('duplicates.stale') }}</Alert
				>
				<div
					v-if="
						preview &&
						keyOf(preview.group) === keyOf(g) &&
						previewEntry
					"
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
						v-if="staysBehind.length"
						status="info"
						data-testid="duplicate-stays"
					>
						<p>{{ t('duplicates.staysTitle') }}</p>
						<ul class="list-disc pl-6">
							<li v-for="(s, i) in staysBehind" :key="i">
								{{
									t('duplicates.quoted', { title: s.title })
								}}:
								{{ s.parts }}
							</li>
						</ul>
					</Alert>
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
			</SettingsCard>
		</div>
	</AppFrame>
</template>
