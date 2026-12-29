<script setup lang="ts">
	import { computed, nextTick, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Plus, Rows3, Trash2 } from '@lucide/vue';
	import {
		Alert,
		Button,
		Checkbox,
		Field,
		IconButton,
		Input,
		NativeSelect,
		Switch,
		Textarea,
	} from '@wirecore/wirelayer-vue';
	import type {
		TemplateDefFieldJs,
		TemplateDefJs,
	} from '@wirevault/core-wasm';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { uuidv7 } from '@wirevault/client/lib/uuid';
	import {
		useDataStore,
		type DataScope,
	} from '@wirevault/client/stores/data';
	import { FIELD_TYPES } from '../vault/editorModel';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { DEFAULT_ICON, TEMPLATE_ICONS } from './templateIcons';

	type Section = TemplateDefJs['sections'][number];

	// A new template (`template` null, empty or as `start`) or a stored one to
	// change.
	const props = defineProps<{
		scope: DataScope;
		template: { id: string; def: TemplateDefJs } | null;
		start?: TemplateDefJs;
	}>();
	const emit = defineEmits<{ saved: [id: string]; cancel: [] }>();
	const { t } = useI18n();
	const errorText = useErrorText();
	const data = useDataStore();
	const iconItems = [...TEMPLATE_ICONS.keys()].map((value) => ({
		value,
		label: t(`icons.${value}`),
	}));

	// A JSON round trip: plain objects the worker can receive.
	const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
	// Unknown keys of a later client stay in the copy and are saved again.
	const draft = ref<TemplateDefJs>(
		props.template || props.start
			? copy(props.template?.def ?? props.start!)
			: {
					kind: 'template',
					name: '',
					icon: DEFAULT_ICON,
					version: 1,
					sections: [{ id: 'main', label: null, fields: [] }],
				}
	);
	// Where the core found a problem: `name`, a section id or a field id.
	const invalid = ref(new Set<string>());
	const error = ref('');
	const busy = ref(false);
	const root = ref<HTMLElement>();
	// The options as typed, per field id: normalised when the field is left.
	const optionText = ref(new Map<string, string>());

	// Labels used by more than one field: a hint, not an error.
	const duplicates = computed(() => {
		const seen = new Map<string, number>();
		for (const s of draft.value.sections)
			for (const f of s.fields) {
				const key = f.label.trim().toLowerCase();
				if (key) seen.set(key, (seen.get(key) ?? 0) + 1);
			}
		return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
	});
	const duplicate = (f: TemplateDefFieldJs) =>
		duplicates.value.has(f.label.trim().toLowerCase());

	const typeItems = FIELD_TYPES.map((value) => ({
		value,
		label: t(`editor.fieldTypes.${value}`),
	}));
	// The role a field of this type can take.
	const ROLES: Record<string, string> = {
		text: 'username',
		email: 'username',
		concealed: 'password',
	};
	const STRING_DEFAULT = [
		'text',
		'url',
		'email',
		'phone',
		'number',
		'multiline',
	];

	function addField(section: Section) {
		section.fields.push({
			id: uuidv7(),
			type: 'text',
			label: t('editor.fieldTypes.text'),
			role: null,
			required: false,
			default: null,
			options: null,
		});
	}

	const addSection = () =>
		draft.value.sections.push({
			id: uuidv7(),
			label: t('editor.newSection'),
			fields: [],
		});

	const removeField = (section: Section, id: string) => {
		section.fields = section.fields.filter((f) => f.id !== id);
	};
	const removeSection = (id: string) => {
		draft.value.sections = draft.value.sections.filter((s) => s.id !== id);
	};

	// Id, label and the required flag stay; role, default and options
	// start over for the new type.
	function setType(field: TemplateDefFieldJs, type: string) {
		optionText.value.delete(field.id);
		Object.assign(field, {
			type,
			role: null,
			default: null,
			options: type === 'select' ? [] : null,
		});
	}

	function setOptions(field: TemplateDefFieldJs) {
		const text = optionText.value.get(field.id);
		if (text === undefined) return;
		optionText.value.delete(field.id);
		field.options = text
			.split('\n')
			.map((o) => o.trim())
			.filter(Boolean);
		if (
			typeof field.default === 'string' &&
			!field.options.includes(field.default)
		)
			field.default = null;
	}

	const setRole = (field: TemplateDefFieldJs, on: boolean) => {
		field.role = on ? (ROLES[field.type] ?? null) : null;
	};

	// Empty inputs mean "none".
	function tidy(def: TemplateDefJs) {
		for (const s of def.sections) {
			if (s.label === '') s.label = null;
			for (const f of s.fields) if (f.default === '') f.default = null;
		}
		return def;
	}

	const valid = (record: TemplateDefJs) =>
		cryptoApi.dataRecordToJson(record).then(
			() => true,
			() => false
		);
	const PROBE: TemplateDefFieldJs = {
		id: 'wv-probe',
		type: 'text',
		label: 'x',
		role: null,
		required: false,
		default: null,
		options: null,
	};
	const probe = (name: string, sections: Section[]) =>
		valid({
			kind: 'template',
			name,
			icon: DEFAULT_ICON,
			version: 1,
			sections,
		});

	/// The core only says "invalid": each part is checked on its own in a
	/// template that is valid otherwise, so the error shows where it is.
	async function locate(def: TemplateDefJs) {
		const found = new Set<string>();
		const alone = (field: TemplateDefFieldJs) => [
			{ id: 'wv-probe-section', label: null, fields: [field] },
		];
		if (!(await probe(def.name, alone(PROBE)))) found.add('name');
		for (const s of def.sections) {
			if (!(await probe('x', [{ ...s, fields: [PROBE] }])))
				found.add(s.id);
			for (const f of s.fields)
				if (!(await probe('x', alone(f)))) found.add(f.id);
		}
		return found;
	}

	async function save() {
		busy.value = true;
		error.value = '';
		invalid.value = new Set();
		try {
			for (const s of draft.value.sections)
				for (const f of s.fields) setOptions(f);
			const record = tidy(copy(draft.value));
			// The core is the judge: nothing is saved that it refuses.
			const refused = await cryptoApi.dataRecordToJson(record).then(
				() => null,
				(e: unknown) => e
			);
			if (refused) {
				invalid.value = await locate(record);
				// Only the size code is "too large"; otherwise, with no part
				// wrong on its own, there are too many parts.
				if ((refused as Error).message === 'ITEM_TOO_LARGE')
					error.value = t('types.tooLarge');
				else if (!invalid.value.size) error.value = t('types.invalid');
				await nextTick();
				root.value
					?.querySelector<HTMLElement>('[aria-invalid="true"]')
					?.focus();
				return;
			}
			emit(
				'saved',
				await data.saveTemplate(
					props.scope,
					props.template?.id ?? null,
					record
				)
			);
		} catch (e) {
			error.value =
				(e as Error).message === 'CONFLICT'
					? t('types.conflict')
					: errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<article
		ref="root"
		data-testid="template-editor"
		class="flex flex-col gap-5 rounded-xl border border-line bg-card p-5"
	>
		<header class="flex flex-col gap-1">
			<h3 class="truncate text-lg font-semibold">
				{{ draft.name || t('types.new') }}
			</h3>
			<p class="text-sm text-muted">{{ t('types.editorHint') }}</p>
		</header>

		<div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
			<Field :label="t('types.name')" :invalid="invalid.has('name')">
				<template v-if="invalid.has('name')" #error>
					<span data-testid="name-error">{{
						t('types.nameInvalid')
					}}</span>
				</template>
				<Input v-model="draft.name" data-testid="template-name" />
			</Field>
			<Field :label="t('types.icon')">
				<NativeSelect
					v-model="draft.icon"
					data-testid="template-icon"
					:items="iconItems"
				/>
			</Field>
		</div>

		<section
			v-for="section in draft.sections"
			:key="section.id"
			class="flex flex-col gap-3"
		>
			<Field
				:label="t('editor.sectionName')"
				:invalid="invalid.has(section.id)"
			>
				<template v-if="invalid.has(section.id)" #error>
					<span :data-testid="`section-error-${section.id}`">{{
						t('types.sectionInvalid')
					}}</span>
				</template>
				<Input
					:model-value="section.label ?? ''"
					:data-testid="`section-label-${section.id}`"
					:placeholder="t('types.noSectionName')"
					@update:model-value="section.label = $event || null"
				/>
			</Field>

			<div
				v-for="field in section.fields"
				:key="field.id"
				:data-testid="`template-field-${field.id}`"
				class="flex flex-col gap-2 rounded-lg border border-line p-2"
			>
				<div class="flex flex-wrap items-end gap-2">
					<Field
						:label="t('types.fieldLabel')"
						:invalid="invalid.has(field.id)"
						:helper-text="
							duplicate(field)
								? t('types.duplicateLabel')
								: undefined
						"
						class="min-w-40 flex-1"
					>
						<template v-if="invalid.has(field.id)" #error>
							<span :data-testid="`field-error-${field.id}`">{{
								t('types.fieldInvalid')
							}}</span>
						</template>
						<Input
							v-model="field.label"
							:data-testid="`field-label-${field.id}`"
						/>
					</Field>
					<Field :label="t('editor.fieldType')" class="w-40">
						<NativeSelect
							:model-value="field.type"
							:items="typeItems"
							:data-testid="`field-type-${field.id}`"
							@update:model-value="
								setType(field, $event as string)
							"
						/>
					</Field>
					<Checkbox
						v-model:checked="field.required"
						:data-testid="`field-required-${field.id}`"
						>{{ t('types.required') }}</Checkbox
					>
					<IconButton
						:icon="Trash2"
						:label="t('types.removeField')"
						variant="text"
						:data-testid="`field-remove-${field.id}`"
						@click="removeField(section, field.id)"
					/>
				</div>
				<Checkbox
					v-if="ROLES[field.type]"
					:checked="field.role !== null"
					:data-testid="`field-role-${field.id}`"
					@update:checked="setRole(field, !!$event)"
					>{{ t(`types.role.${ROLES[field.type]}`) }}</Checkbox
				>
				<template v-if="field.type === 'select'">
					<Field :label="t('editor.options')">
						<Textarea
							:model-value="
								optionText.get(field.id) ??
								(field.options ?? []).join('\n')
							"
							:data-testid="`field-options-${field.id}`"
							@update:model-value="
								optionText.set(field.id, $event ?? '')
							"
							@blur="setOptions(field)"
						/>
					</Field>
					<Field :label="t('types.default')">
						<NativeSelect
							:model-value="
								(field.default as string | null) ?? ''
							"
							:items="
								(field.options ?? []).map((o) => ({
									value: o,
									label: o,
								}))
							"
							:placeholder="t('editor.noChoice')"
							:data-testid="`field-default-${field.id}`"
							@update:model-value="
								field.default = ($event as string) || null
							"
						/>
					</Field>
				</template>
				<Switch
					v-else-if="field.type === 'boolean'"
					:checked="field.default === true"
					:data-testid="`field-default-${field.id}`"
					@update:checked="field.default = !!$event"
					>{{ t('types.default') }}</Switch
				>
				<Field
					v-else-if="STRING_DEFAULT.includes(field.type)"
					:label="t('types.default')"
				>
					<Input
						:model-value="(field.default as string | null) ?? ''"
						:data-testid="`field-default-${field.id}`"
						@update:model-value="field.default = $event || null"
					/>
				</Field>
			</div>

			<div class="flex flex-wrap gap-2">
				<Button
					variant="outline"
					size="sm"
					:leading-icon="Plus"
					:data-testid="`add-field-${section.id}`"
					@click="addField(section)"
					>{{ t('editor.addField') }}</Button
				>
				<Button
					v-if="draft.sections.length > 1"
					variant="text"
					size="sm"
					color="danger"
					:data-testid="`section-remove-${section.id}`"
					@click="removeSection(section.id)"
					>{{ t('types.removeSection') }}</Button
				>
			</div>
		</section>

		<div>
			<Button
				variant="outline"
				size="sm"
				:leading-icon="Rows3"
				data-testid="add-section"
				@click="addSection"
				>{{ t('editor.addSection') }}</Button
			>
		</div>

		<Alert v-if="error" status="danger" data-testid="form-error">{{
			error
		}}</Alert>
		<div class="flex justify-end gap-2">
			<Button
				variant="text"
				data-testid="template-cancel"
				:disabled="busy"
				@click="emit('cancel')"
				>{{ t('editor.cancel') }}</Button
			>
			<Button data-testid="template-save" :loading="busy" @click="save">{{
				t('editor.save')
			}}</Button>
		</div>
	</article>
</template>
