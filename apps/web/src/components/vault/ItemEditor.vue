<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Input,
		NativeSelect,
		confirm,
		toast,
	} from '@wirecore/wirelayer-vue';
	import type { FieldJs, ItemJs, SectionJs } from '@wirevault/core-wasm';
	import { cryptoApi } from '../../crypto/cryptoApi';
	import { errorCode } from '../../lib/errors';
	import { uuidv7 } from '../../lib/uuid';
	import { useHealthStore } from '../../stores/health';
	import { useItemsStore, type DecryptedItem } from '../../stores/items';
	import { FIELD_TYPES, emptyValue } from './editorModel';
	import { canWrite } from './model';
	import FieldEditor from './FieldEditor.vue';

	// A draft (revision 0) or an item to edit.
	const props = defineProps<{ entry: DecryptedItem }>();
	const emit = defineEmits<{ saved: [entry: DecryptedItem]; cancel: [] }>();
	const i18n = useI18n();
	const { t } = i18n;
	const items = useItemsStore();
	const health = useHealthStore();

	// A JSON round trip: plain objects, and no `undefined` values that wasm
	// would read as null.
	const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
	// `base` is the item as the editor opened: the common ancestor for a merge.
	const base = copy(props.entry.item);
	const baseJson = JSON.stringify(base);
	const draft = ref<ItemJs>(copy(base));

	// The server refuses writes to a vault with `read`; the editor does not offer them.
	const writable = computed(() =>
		canWrite(items.vaults, props.entry.vaultId)
	);
	const busy = ref(false);
	const error = ref('');
	const newType = ref<string>('text');

	const typeItems = FIELD_TYPES.map((value) => ({
		value,
		label: t(`editor.fieldTypes.${value}`),
	}));

	const fieldLabel = (f: FieldJs) => {
		const key = `templates.${draft.value.type}.fields.${f.id}`;
		return f.label ?? (i18n.te(key) ? t(key) : f.id);
	};
	const sectionLabel = (s: SectionJs) => {
		const key = `templates.sections.${s.id}`;
		return s.label ?? (i18n.te(key) ? t(key) : '');
	};
	const typeName = computed(() => {
		const key = `templates.${draft.value.type}.name`;
		return i18n.te(key) ? t(key) : draft.value.type;
	});

	function addField(section: SectionJs, type: string, at?: number) {
		const field: FieldJs = {
			id: uuidv7(),
			type,
			role: null,
			label: t(`editor.fieldTypes.${type}`),
			value: emptyValue(type),
		};
		if (type === 'select') field.options = [];
		section.fields.splice(at ?? section.fields.length, 0, field);
	}

	// An extra URL goes right after the last one.
	function addUrl() {
		const section = draft.value.sections[0];
		if (!section) return;
		const last = section.fields.findLastIndex((f) => f.type === 'url');
		addField(section, 'url', last + 1 || undefined);
	}

	const addSection = () =>
		draft.value.sections.push({
			id: uuidv7(),
			label: t('editor.newSection'),
			fields: [],
		});

	const removeField = (section: SectionJs, id: string) => {
		section.fields = section.fields.filter((f) => f.id !== id);
	};

	// What a conflict entry (a field id, a section id or `title`) is called.
	function nameOf(id: string) {
		if (id === 'title') return t('editor.title');
		if (id === 'type') return t('editor.itemType');
		for (const s of draft.value.sections) {
			if (s.id === id) return sectionLabel(s) || id;
			const f = s.fields.find((x) => x.id === id);
			if (f) return fieldLabel(f);
		}
		return id;
	}

	function messageOf(e: unknown) {
		if (errorCode(e) === 'S-CF') return t('editor.changedElsewhere');
		const code = e instanceof Error ? e.message : '';
		// RO-VER: the local key version is stale (see `errors`).
		return i18n.te(`editor.errors.${code}`)
			? t(`editor.errors.${code}`)
			: i18n.te(`errors.${code}`)
				? t(`errors.${code}`)
				: t('errors.generic');
	}

	async function save() {
		if (!writable.value) return;
		busy.value = true;
		error.value = '';
		try {
			const item = copy(draft.value);
			// The core checks the limits first: nothing is sent for an item that
			// is too large or invalid.
			await cryptoApi.validateItem(item);
			const saved = await items.save({ ...props.entry, item }, base);
			if (saved.conflicts?.length)
				toast({
					type: 'warning',
					title: t('editor.conflictTitle'),
					description: t('editor.conflictBody', {
						fields: saved.conflicts.map(nameOf).join(', '),
					}),
				});
			emit('saved', saved);
			// Not awaited: the notice appears at the field when the check is done.
			void health.checkSaved(saved.id, saved.item, base);
		} catch (e) {
			error.value = messageOf(e);
		} finally {
			busy.value = false;
		}
	}

	/// Whether the editor may be left: true if nothing changed or the user
	/// agrees to discard the changes.
	async function leave() {
		if (JSON.stringify(draft.value) === baseJson) return true;
		return confirm({
			title: t('editor.discardTitle'),
			description: t('editor.discardBody'),
			confirmLabel: t('editor.discard'),
			cancelLabel: t('editor.keepEditing'),
			status: 'danger',
		});
	}
	defineExpose({ leave });

	async function cancel() {
		if (await leave()) emit('cancel');
	}
</script>

<template>
	<article data-testid="item-editor" class="flex flex-col gap-4 p-2">
		<header class="flex flex-col gap-2">
			<p class="text-sm">{{ typeName }}</p>
			<Input
				v-model="draft.title"
				data-testid="title"
				:aria-label="t('editor.title')"
				:placeholder="t('editor.title')"
			/>
		</header>

		<section
			v-for="section in draft.sections"
			:key="section.id"
			class="flex flex-col gap-3"
		>
			<Input
				v-if="section.label !== null"
				v-model="section.label"
				:data-testid="`section-label-${section.id}`"
				:aria-label="t('editor.sectionName')"
			/>
			<h3 v-else-if="sectionLabel(section)" class="font-semibold">
				{{ sectionLabel(section) }}
			</h3>
			<FieldEditor
				v-for="(field, index) in section.fields"
				:key="field.id"
				:model-value="field"
				:label="fieldLabel(field)"
				@update:model-value="section.fields[index] = $event"
				@remove="removeField(section, field.id)"
			/>
			<div class="flex gap-2">
				<NativeSelect
					v-model="newType"
					data-testid="add-field-type"
					:items="typeItems"
					:aria-label="t('editor.fieldType')"
				/>
				<Button
					variant="secondary"
					data-testid="add-field"
					@click="addField(section, newType)"
					>{{ t('editor.addField') }}</Button
				>
			</div>
		</section>

		<div class="flex gap-2">
			<Button
				v-if="draft.type === 'login'"
				variant="secondary"
				data-testid="add-url"
				@click="addUrl"
				>{{ t('editor.addUrl') }}</Button
			>
			<Button
				variant="secondary"
				data-testid="add-section"
				@click="addSection"
				>{{ t('editor.addSection') }}</Button
			>
		</div>

		<Alert v-if="error" status="danger" data-testid="form-error">{{
			error
		}}</Alert>
		<Alert v-if="!writable" status="info">{{ t('vault.readOnly') }}</Alert>
		<div class="flex gap-2">
			<Button
				v-if="writable"
				data-testid="save"
				:disabled="busy"
				@click="save"
				>{{ t('editor.save') }}</Button
			>
			<Button
				variant="secondary"
				data-testid="cancel"
				:disabled="busy"
				@click="cancel"
				>{{ t('editor.cancel') }}</Button
			>
		</div>
	</article>
</template>
