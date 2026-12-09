<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Button } from '@wirecore/wirelayer-vue';
	import type { FieldJs, SectionJs } from '@wirevault/core-wasm';
	import type { DecryptedItem } from '../../stores/items';
	import FieldView from './FieldView.vue';

	const props = defineProps<{ entry: DecryptedItem }>();
	const emit = defineEmits<{ copied: []; edit: [] }>();
	const i18n = useI18n();
	const { t } = i18n;
	const te = (key: string) => i18n.te(key);

	// Template fields carry no label: the client translates by id.
	const fieldLabel = (f: FieldJs) => {
		const key = `templates.${props.entry.item.type}.fields.${f.id}`;
		return f.label ?? (te(key) ? t(key) : f.id);
	};
	const sectionLabel = (s: SectionJs) => {
		const key = `templates.sections.${s.id}`;
		return s.label ?? (te(key) ? t(key) : '');
	};
	// Known types without a value stay out; unknown ones always show the notice.
	const shown = (s: SectionJs) =>
		s.fields.filter(
			(f) =>
				f.value !== '' &&
				f.value !== null &&
				f.value !== undefined &&
				f.value !== false
		);
	const typeName = () => {
		const key = `templates.${props.entry.item.type}.name`;
		return te(key) ? t(key) : props.entry.item.type;
	};
</script>

<template>
	<article data-testid="item-detail" class="flex flex-col gap-4 p-2">
		<header>
			<h2 class="text-xl font-semibold">
				{{ entry.item.title || t('vault.untitled') }}
			</h2>
			<p class="text-sm">{{ typeName() }}</p>
			<Button
				v-if="!entry.deletedAt"
				variant="secondary"
				data-testid="edit"
				@click="emit('edit')"
				>{{ t('editor.edit') }}</Button
			>
		</header>
		<section
			v-for="section in entry.item.sections"
			:key="section.id"
			class="flex flex-col gap-3"
		>
			<h3 v-if="sectionLabel(section)" class="font-semibold">
				{{ sectionLabel(section) }}
			</h3>
			<FieldView
				v-for="field in shown(section)"
				:key="field.id"
				:field="field"
				:label="fieldLabel(field)"
				@copied="emit('copied')"
			/>
		</section>
	</article>
</template>
