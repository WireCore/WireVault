<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Plus } from '@lucide/vue';
	import { Alert, Button, confirm } from '@wirecore/wirelayer-vue';
	import type { TemplateDefJs } from '@wirevault/core-wasm';
	import {
		useDataStore,
		type DataScope,
	} from '@wirevault/client/stores/data';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { BUILTIN_TYPES } from '@wirevault/ui/itemTypes';
	import { useFromBuiltin } from './fromBuiltin';
	import { iconOf } from './templateIcons';
	import TemplateEditor from './TemplateEditor.vue';

	// The templates (custom item types) of the user or of an org; only those
	// who may write the data vault change them, the others read them.
	// `create`: starts with the editor of a new one, `edit`: of that one,
	// `from`: of a new one with the fields of that built-in type.
	const props = defineProps<{
		scope: DataScope;
		create?: boolean;
		edit?: string;
		from?: string;
	}>();
	const emit = defineEmits<{ closed: [] }>();
	const { t } = useI18n();
	const errorText = useErrorText();
	const data = useDataStore();

	const list = computed(() => data.templates(props.scope));
	const editable = computed(() => data.canEdit(props.scope));
	// The template in the editor: `null` for a new one.
	const editing = ref<{ id: string; def: TemplateDefJs } | null | undefined>(
		!editable.value
			? undefined
			: props.create
				? null
				: list.value.find((e) => e.id === props.edit)
	);
	const error = ref('');
	const start = ref<TemplateDefJs>();
	const fromBuiltin = useFromBuiltin();
	onMounted(async () => {
		if (!editable.value || !BUILTIN_TYPES.includes(props.from ?? ''))
			return;
		try {
			start.value = await fromBuiltin(props.from!);
			editing.value = null;
		} catch (e) {
			error.value = errorText(e);
		}
	});

	function close() {
		editing.value = undefined;
		start.value = undefined;
		if (props.create || props.edit || props.from) emit('closed');
	}

	async function remove(id: string, name: string) {
		const sure = await confirm({
			title: t('types.deleteTitle'),
			description: t('types.deleteBody', { name }),
			confirmLabel: t('types.delete'),
			cancelLabel: t('editor.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		error.value = '';
		try {
			await data.deleteTemplate(props.scope, id);
		} catch (e) {
			error.value =
				(e as Error).message === 'CONFLICT'
					? t('types.conflict')
					: errorText(e);
		}
	}
</script>

<template>
	<section data-testid="template-list" class="flex flex-col gap-3">
		<TemplateEditor
			v-if="editing !== undefined"
			:scope="scope"
			:template="editing"
			:start="start"
			@saved="close"
			@cancel="close"
		/>
		<template v-else>
			<p v-if="!editable" data-testid="templates-readonly">
				{{ t('types.readOnly') }}
			</p>
			<p v-if="!list.length" class="text-sm text-muted">
				{{ t('types.none') }}
			</p>
			<ul class="flex flex-col gap-2">
				<li
					v-for="entry in list"
					:key="entry.id"
					:data-testid="`template-${entry.id}`"
					class="flex items-center gap-3 rounded-lg border border-line p-2"
				>
					<span
						class="flex size-9 shrink-0 items-center justify-center rounded-md bg-line"
						aria-hidden="true"
						><component :is="iconOf(entry.def.icon)" class="size-4"
					/></span>
					<span
						class="min-w-0 grow truncate font-medium"
						:title="entry.def.name"
						>{{ entry.def.name }}</span
					>
					<template v-if="editable">
						<Button
							variant="secondary"
							size="sm"
							:data-testid="`template-edit-${entry.id}`"
							@click="editing = { id: entry.id, def: entry.def }"
							>{{ t('types.edit') }}</Button
						>
						<Button
							variant="secondary"
							size="sm"
							:data-testid="`template-delete-${entry.id}`"
							@click="remove(entry.id, entry.def.name)"
							>{{ t('types.delete') }}</Button
						>
					</template>
				</li>
			</ul>
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<div v-if="editable">
				<Button
					variant="outline"
					size="sm"
					:leading-icon="Plus"
					data-testid="template-new"
					@click="editing = null"
					>{{ t('types.new') }}</Button
				>
			</div>
		</template>
	</section>
</template>
