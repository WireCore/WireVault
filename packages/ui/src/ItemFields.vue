<script setup lang="ts">
	import { ref, watch } from 'vue';
	import type { FieldJs, ItemJs, SectionJs } from '@wirevault/core-wasm';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import type { DecryptedItem } from '@wirevault/client/stores/items';
	import FieldView from './FieldView.vue';
	import { plain, useTypeLabels } from './itemTypes';

	// The read-only sections of an item, with their non-empty fields.
	const props = defineProps<{ entry: DecryptedItem }>();
	const emit = defineEmits<{ copied: [] }>();
	// The caller may show a field itself (the web app adds leak notices and
	// the SSH key export).
	defineSlots<{
		field?(props: { field: FieldJs; label: string }): unknown;
	}>();

	const { template, fieldLabel, sectionLabel } = useTypeLabels(
		() => props.entry.item.type,
		() => props.entry.vaultId
	);
	// The item as shown: brought up to its readable template (display only,
	// nothing is saved).
	const item = ref<ItemJs>(props.entry.item);
	let reconciling = 0;
	watch(
		[() => props.entry.item, template],
		async ([stored, def]) => {
			const mine = ++reconciling;
			item.value = stored;
			if (!def) return;
			const reconciled = await cryptoApi
				.reconcileItem(plain(stored), plain(def))
				.catch(() => stored);
			if (mine === reconciling) item.value = reconciled;
		},
		{ immediate: true }
	);
	// Only empty values of known text-like types stay out; unknown types
	// always show the notice and a boolean `false` shows as "No".
	const TEXT_LIKE = [
		'text',
		'concealed',
		'url',
		'email',
		'phone',
		'number',
		'multiline',
		'totp',
		'reference',
		'date',
		'monthYear',
		'select',
	];
	const shown = (s: SectionJs) =>
		s.fields.filter(
			(f) =>
				!TEXT_LIKE.includes(f.type) ||
				(f.value !== '' && f.value !== null && f.value !== undefined)
		);
</script>

<template>
	<template v-for="section in item.sections" :key="section.id">
		<section v-if="shown(section).length" class="flex flex-col gap-2">
			<h3 v-if="sectionLabel(section)" class="text-sm font-semibold">
				{{ sectionLabel(section) }}
			</h3>
			<div
				class="divide-y divide-line overflow-hidden rounded-lg border border-line"
			>
				<template v-for="field in shown(section)" :key="field.id">
					<slot
						name="field"
						:field="field"
						:label="fieldLabel(field)"
					>
						<FieldView
							:field="field"
							:label="fieldLabel(field)"
							@copied="emit('copied')"
						/>
					</slot>
				</template>
			</div>
		</section>
	</template>
</template>
