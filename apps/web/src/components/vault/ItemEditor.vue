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
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { uuidv7 } from '@wirevault/client/lib/uuid';
	import { useDataStore } from '@wirevault/client/stores/data';
	import { useHealthStore } from '@wirevault/client/stores/health';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { FIELD_TYPES, emptyValue } from './editorModel';
	import {
		plain,
		useTypeChoices,
		useTypeLabels,
	} from '@wirevault/ui/itemTypes';
	import { canWrite } from './model';
	import { useErrorText } from '@wirevault/ui/errorText';
	import FieldEditor from './FieldEditor.vue';

	// A draft (revision 0) or an item to edit.
	const props = defineProps<{ entry: DecryptedItem }>();
	const emit = defineEmits<{ saved: [entry: DecryptedItem]; cancel: [] }>();
	const i18n = useI18n();
	const { t } = i18n;
	const errorText = useErrorText();
	const items = useItemsStore();
	const health = useHealthStore();
	const data = useDataStore();

	const copy = plain;
	// `base` is the item as the editor opened: the common ancestor for a merge.
	const base = copy(props.entry.item);
	const draft = ref<ItemJs>(copy(base));
	// The draft as opened, for "anything changed?".
	let startJson = JSON.stringify(base);
	const { template, fromTemplate, fieldLabel, sectionLabel, typeName } =
		useTypeLabels(
			() => draft.value.type,
			() => props.entry.vaultId
		);
	// With a readable template the editor starts from the item brought up to
	// it; saving writes that.
	const ready = ref(!template.value);
	if (template.value)
		void cryptoApi
			.reconcileItem(copy(base), copy(template.value))
			.then((item) => {
				draft.value = item;
				startJson = JSON.stringify(item);
			})
			.catch(() => {})
			.finally(() => {
				ready.value = true;
			});
	// Template fields left empty after a refused save.
	const missing = ref<string[]>([]);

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

	const choices = useTypeChoices();
	const changeTo = ref('');
	const targets = computed(() =>
		choices(props.entry.vaultId).filter((c) => c.value !== draft.value.type)
	);
	// Previews the draft as type `type`; only saving writes it.
	async function changeType(type: string) {
		changeTo.value = '';
		if (!type) return;
		error.value = '';
		const def = data.templateFor(type, props.entry.vaultId);
		try {
			draft.value = await cryptoApi.changeItemType(
				copy(draft.value),
				def
					? { templateId: type.slice(2), template: copy(def) }
					: { builtin: type }
			);
			missing.value = [];
		} catch (e) {
			error.value = messageOf(e);
		}
	}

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
		// A template field the draft lacks (its reconcile failed).
		for (const s of template.value?.sections ?? []) {
			const f = s.fields.find((x) => x.id === id);
			if (f) return f.label;
		}
		return id;
	}

	function messageOf(e: unknown) {
		if (errorCode(e) === 'S-CF') return t('editor.changedElsewhere');
		const code = e instanceof Error ? e.message : '';
		// RO-VER: the local key version is stale (see `errors`).
		return i18n.te(`editor.errors.${code}`)
			? t(`editor.errors.${code}`)
			: errorText(e);
	}

	async function save() {
		if (!writable.value) return;
		busy.value = true;
		error.value = '';
		try {
			const item = copy(draft.value);
			missing.value = template.value
				? await cryptoApi.missingRequired(item, copy(template.value))
				: [];
			if (missing.value.length) {
				error.value = t('editor.requiredMissing', {
					fields: missing.value.map(nameOf).join(', '),
				});
				return;
			}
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
		if (JSON.stringify(draft.value) === startJson) return true;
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
	<article
		v-if="ready"
		data-testid="item-editor"
		class="flex flex-col gap-4 p-2"
	>
		<header class="flex flex-col gap-2">
			<div class="flex flex-wrap items-center gap-2">
				<p class="text-sm">{{ typeName }}</p>
				<NativeSelect
					v-model="changeTo"
					data-testid="change-type"
					:items="targets"
					:placeholder="t('editor.changeType')"
					:aria-label="t('editor.changeType')"
					@update:model-value="changeType"
				/>
			</div>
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
				v-if="section.label !== null && !fromTemplate(section.id)"
				v-model="section.label"
				:data-testid="`section-label-${section.id}`"
				:aria-label="t('editor.sectionName')"
			/>
			<h3 v-else-if="sectionLabel(section)" class="font-semibold">
				{{ sectionLabel(section) }}
			</h3>
			<template v-for="(field, index) in section.fields" :key="field.id">
				<FieldEditor
					:model-value="field"
					:label="fieldLabel(field)"
					:fixed="fromTemplate(field.id)"
					:missing="
						missing.includes(field.id)
							? `missing-${field.id}`
							: undefined
					"
					@update:model-value="section.fields[index] = $event"
					@remove="removeField(section, field.id)"
				/>
				<p
					v-if="missing.includes(field.id)"
					:id="`missing-${field.id}`"
					:data-testid="`missing-${field.id}`"
					class="text-sm"
				>
					{{ t('editor.required') }}
				</p>
			</template>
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
