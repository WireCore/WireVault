<script setup lang="ts">
	import { reactive } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Button, Field, NativeSelect } from '@wirecore/wirelayer-vue';
	import type { CsvMappingJs } from '@wirevault/core-wasm';

	const FIELDS = [
		'title',
		'username',
		'password',
		'url',
		'totp',
		'notes',
		'folder',
	] as const;

	const props = defineProps<{ headers: string[]; rows: string[][] }>();
	const emit = defineEmits<{ submit: [mapping: CsvMappingJs] }>();
	const { t } = useI18n();

	// '' means "not used"; the value of a column is its index.
	const chosen = reactive<Record<string, string>>({});
	const options = [
		{ value: '', label: t('transfer.mapNone') },
		...props.headers.map((h, i) => ({ value: String(i), label: h })),
	];

	function submit() {
		// `chosen` only has the keys of FIELDS (the selects below).
		const mapping: CsvMappingJs = Object.fromEntries(
			Object.entries(chosen)
				.filter(([, column]) => column)
				.map(([f, column]) => [f, Number(column)])
		);
		emit('submit', mapping);
	}
</script>

<template>
	<div class="flex flex-col gap-3">
		<p>{{ t('transfer.mapHint') }}</p>
		<div class="overflow-auto" data-testid="csv-preview">
			<table class="text-left text-sm">
				<thead>
					<tr>
						<th v-for="h in headers" :key="h" class="pr-4">
							{{ h }}
						</th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="(row, i) in rows" :key="i">
						<td v-for="(cell, j) in row" :key="j" class="pr-4">
							{{ cell }}
						</td>
					</tr>
				</tbody>
			</table>
		</div>
		<Field
			v-for="f in FIELDS"
			:key="f"
			:label="t(`transfer.mapFields.${f}`)"
		>
			<NativeSelect
				v-model="chosen[f]"
				:data-testid="`map-${f}`"
				:items="options"
			/>
		</Field>
		<Button data-testid="mapping-submit" @click="submit">{{
			t('transfer.mapSubmit')
		}}</Button>
	</div>
</template>
