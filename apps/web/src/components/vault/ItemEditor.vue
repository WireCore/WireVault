<script setup lang="ts">
	import { computed, ref, useTemplateRef } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ImagePlus, Link, Pencil, Plus, Rows3, X } from '@lucide/vue';
	import {
		Alert,
		Avatar,
		Button,
		Field,
		IconButton,
		Input,
		Menu,
		NativeSelect,
		confirm,
		toast,
		type MenuEntry,
	} from '@wirecore/wirelayer-vue';
	import type { FieldJs, ItemJs, SectionJs } from '@wirevault/core-wasm';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { changeType as asType } from '@wirevault/client/lib/changeType';
	import { itemIcon } from '@wirevault/client/lib/imageData';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { uuidv7 } from '@wirevault/client/lib/uuid';
	import { useDataStore } from '@wirevault/client/stores/data';
	import { useHealthStore } from '@wirevault/client/stores/health';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { FIELD_TYPES, emptyValue, fieldSpan } from './editorModel';
	import {
		plain,
		useTypeChoices,
		useTypeLabels,
	} from '@wirevault/ui/itemTypes';
	import { canEditItem } from './model';
	import { useErrorText } from '@wirevault/ui/errorText';
	import FieldEditor from './FieldEditor.vue';
	import ItemAvatar from './ItemAvatar.vue';
	import { typeIcon } from './typeIcons';
	import { vaultIcon } from '../../lib/vaultIcon';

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
	const startJson = ref(JSON.stringify(base));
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
				startJson.value = JSON.stringify(item);
			})
			.catch(() => {})
			.finally(() => {
				ready.value = true;
			});
	// Template fields left empty after a refused save.
	const missing = ref<string[]>([]);

	// The server refuses writes to a vault with `read`; the editor does not offer them.
	const writable = computed(() => canEditItem(items, props.entry));
	const busy = ref(false);
	const error = ref('');
	const dirty = computed(
		() => JSON.stringify(draft.value) !== startJson.value
	);

	// The field types of the "add field" menu.
	const fieldMenu: MenuEntry[] = FIELD_TYPES.map((value) => ({
		value,
		label: t(`editor.fieldTypes.${value}`),
	}));

	const choices = useTypeChoices();
	// All types, the current one (the select shows it) even if it is not
	// offered any more (a template that is gone).
	const types = computed(() => {
		const all = choices(props.entry.vaultId);
		return all.some((c) => c.value === draft.value.type)
			? all
			: [{ value: draft.value.type, label: typeName.value }, ...all];
	});
	const vaultName = computed(
		() => items.vaults.find((v) => v.id === props.entry.vaultId)?.name ?? ''
	);
	// Required fields of the item's template.
	const required = computed(
		() =>
			new Set(
				(template.value?.sections ?? [])
					.flatMap((s) => s.fields)
					.filter((f) => f.required)
					.map((f) => f.id)
			)
	);
	// Raised when a type change fails: the select starts over from the
	// draft's type.
	const typeReset = ref(0);
	// Previews the draft as type `type`; only saving writes it. Values the new
	// type has no field for go only with the user's consent.
	async function changeType(type: string) {
		if (!type || type === draft.value.type) return;
		error.value = '';
		const def = data.templateFor(type, props.entry.vaultId);
		try {
			const { item, lost } = await asType(
				copy(draft.value),
				def
					? { templateId: type.slice(2), template: copy(def) }
					: { builtin: type }
			);
			if (lost.length && !(await dropFields(type, lost))) {
				typeReset.value++;
				return;
			}
			draft.value = item;
			missing.value = [];
		} catch (e) {
			error.value = messageOf(e);
			typeReset.value++;
		}
	}

	const file = useTemplateRef('file');
	const icon = computed(() => itemIcon(draft.value));
	async function pickIcon(event: Event) {
		const input = event.target as HTMLInputElement;
		const chosen = input.files?.[0];
		// The same file can be chosen again.
		input.value = '';
		if (!chosen) return;
		error.value = '';
		try {
			draft.value.icon = await vaultIcon(chosen);
		} catch {
			error.value = t('vault.iconUnreadable');
		}
	}

	const dropFields = (type: string, lost: FieldJs[]) =>
		confirm({
			title: t('editor.typeLossTitle'),
			description: t('editor.typeLossBody', {
				type: types.value.find((c) => c.value === type)?.label ?? type,
				fields: lost.map(fieldLabel).join(', '),
			}),
			confirmLabel: t('editor.typeLossConfirm'),
			cancelLabel: t('editor.cancel'),
			status: 'danger',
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
		if (!dirty.value) return true;
		return confirm({
			title: t('editor.discardTitle'),
			description: draft.value.title
				? t('editor.discardBodyNamed', { title: draft.value.title })
				: t('editor.discardBody'),
			confirmLabel: t('editor.discard'),
			cancelLabel: t('editor.keepEditing'),
			status: 'danger',
			icon: Pencil,
			// Keeping the edit is the safe choice: it is the filled button.
			confirmButton: { variant: 'text', color: 'danger' },
			cancelButton: { variant: 'primary' },
		});
	}
	defineExpose({ leave });

	async function cancel() {
		if (await leave()) emit('cancel');
	}
</script>

<template>
	<article v-if="ready" data-testid="item-editor" class="flex flex-col">
		<div class="flex flex-col gap-5 p-4 lg:p-6">
			<header class="flex flex-wrap items-end gap-3">
				<div class="flex flex-col gap-1">
					<span class="text-sm font-medium" aria-hidden="true">{{
						t('editor.icon')
					}}</span>
					<div class="flex items-center">
						<button
							type="button"
							class="group relative cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
							:aria-label="t('editor.iconChoose')"
							:title="t('editor.iconChoose')"
							data-testid="item-icon"
							@click="file?.click()"
						>
							<ItemAvatar
								v-if="draft.title || icon"
								:type="draft.type"
								:title="draft.title"
								:icon="icon"
							/>
							<Avatar
								v-else
								aria-hidden="true"
								shape="square"
								:icon="typeIcon(draft.type, template?.icon)"
								class="shrink-0"
							/>
							<span
								class="absolute -end-1.5 -bottom-1.5 flex size-5 items-center justify-center rounded-full border border-line bg-bg text-muted group-hover:text-fg"
								><ImagePlus class="size-3" aria-hidden="true"
							/></span>
						</button>
						<IconButton
							v-if="icon"
							variant="text"
							size="sm"
							class="ms-2"
							:icon="X"
							:label="t('editor.iconRemove')"
							:title="t('editor.iconRemove')"
							data-testid="item-icon-remove"
							@click="delete draft.icon"
						/>
					</div>
					<input
						ref="file"
						type="file"
						accept="image/png,image/jpeg,image/webp"
						class="hidden"
						data-testid="item-icon-file"
						@change="pickIcon"
					/>
				</div>
				<Field :label="t('editor.title')" class="min-w-40 flex-[2]">
					<Input
						v-model="draft.title"
						data-testid="title"
						:placeholder="
							draft.type === 'login'
								? t('editor.titleExample')
								: t('editor.title')
						"
					/>
				</Field>
				<Field :label="t('editor.itemType')" class="min-w-32 flex-1">
					<NativeSelect
						:key="typeReset"
						:model-value="draft.type"
						data-testid="change-type"
						:items="types"
						@update:model-value="changeType"
					/>
				</Field>
				<Field :label="t('editor.vault')" class="min-w-32 flex-1">
					<NativeSelect
						:model-value="entry.vaultId"
						data-testid="editor-vault"
						disabled
						:items="[{ value: entry.vaultId, label: vaultName }]"
					/>
				</Field>
			</header>

			<div
				class="flex flex-col gap-5 rounded-xl border border-line bg-card p-5"
			>
				<section
					v-for="(section, at) in draft.sections"
					:key="section.id"
					class="grid grid-cols-6 gap-x-3 gap-y-4"
				>
					<Field
						v-if="
							section.label !== null && !fromTemplate(section.id)
						"
						:label="t('editor.sectionName')"
						class="col-span-6"
					>
						<Input
							v-model="section.label"
							:data-testid="`section-label-${section.id}`"
						/>
					</Field>
					<h3
						v-else-if="sectionLabel(section)"
						class="col-span-6 text-sm font-semibold"
					>
						{{ sectionLabel(section) }}
					</h3>
					<div
						v-for="(field, index) in section.fields"
						:key="field.id"
						:class="fieldSpan(draft.type, field)"
						class="flex min-w-0 flex-col gap-1"
					>
						<FieldEditor
							:model-value="field"
							:label="fieldLabel(field)"
							:fixed="fromTemplate(field.id)"
							:hint="
								draft.type === 'note' &&
								field.type === 'multiline'
									? t('editor.markdownHint')
									: undefined
							"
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
							class="text-xs text-danger"
						>
							{{ t('editor.required') }}
						</p>
						<p
							v-else-if="required.has(field.id)"
							class="text-xs text-muted"
						>
							{{ t('editor.required') }}
						</p>
					</div>
					<div
						v-if="at < draft.sections.length - 1"
						class="col-span-6"
					>
						<Menu
							:items="fieldMenu"
							placement="bottom-start"
							@select="addField(section, $event)"
						>
							<Button
								variant="outline"
								size="sm"
								:leading-icon="Plus"
								data-testid="add-field"
								>{{ t('editor.addField') }}</Button
							>
						</Menu>
					</div>
				</section>
			</div>

			<div class="flex flex-wrap gap-2">
				<Menu
					v-if="draft.sections.length"
					:items="fieldMenu"
					placement="bottom-start"
					@select="
						addField(
							draft.sections[draft.sections.length - 1],
							$event
						)
					"
				>
					<Button
						variant="outline"
						size="sm"
						:leading-icon="Plus"
						data-testid="add-field"
						>{{ t('editor.addField') }}</Button
					>
				</Menu>
				<Button
					v-if="draft.type === 'login'"
					variant="outline"
					size="sm"
					:leading-icon="Link"
					data-testid="add-url"
					@click="addUrl"
					>{{ t('editor.addUrl') }}</Button
				>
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
			<Alert v-if="!writable" status="info">{{
				t('vault.readOnly')
			}}</Alert>
		</div>
		<footer
			class="sticky bottom-0 z-10 flex items-center justify-end gap-3 border-t border-line bg-bg px-4 py-3 lg:px-6"
		>
			<span
				v-if="dirty"
				role="status"
				class="me-auto text-sm text-muted"
				data-testid="unsaved"
				>{{ t('editor.unsaved') }}</span
			>
			<Button
				variant="text"
				data-testid="cancel"
				:disabled="busy"
				@click="cancel"
				>{{ t('editor.cancel') }}</Button
			>
			<Button
				v-if="writable"
				data-testid="save"
				:disabled="busy"
				@click="save"
				>{{ t('editor.save') }}</Button
			>
		</footer>
	</article>
</template>
