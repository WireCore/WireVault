<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ShieldAlert, Star } from '@lucide/vue';
	import { Badge, Button, Checkbox } from '@wirecore/wirelayer-vue';
	import { useHealthStore } from '@wirevault/client/stores/health';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { subtitle } from './model';
	import { DRAG_TYPE, nextSelection } from './selection';
	import { itemIcon } from '@wirevault/client/lib/imageData';
	import ItemAvatar from './ItemAvatar.vue';
	import SharedOrigin from './SharedOrigin.vue';

	const props = defineProps<{
		entries: DecryptedItem[];
		unreadable: string[];
		// The unreadable items are in the trash: they can only be deleted.
		trashed?: boolean;
		selected?: string;
		// "Shared with me": each shared item says where it comes from.
		origin?: boolean;
		// Multi-selection: the picked ids (`v-model:picked`); unset, none.
		picked?: string[];
		// Shows every checkbox; else a row's appears in place of its picture
		// on hover or focus, and all of them once one is picked.
		picking?: boolean;
		// All of one vault: the rows need not name it.
		inVault?: boolean;
	}>();
	const emit = defineEmits<{
		trash: [id: string];
		purge: [id: string];
		'update:picked': [ids: string[]];
	}>();
	const { t } = useI18n();
	const store = useItemsStore();
	const health = useHealthStore();
	const list = ref<HTMLUListElement>();
	// A set: a long list with all of it picked stays fast.
	const isPicked = computed(() => new Set(props.picked));
	const boxes = computed(() => props.picking || !!props.picked?.length);
	// Where a Shift range starts.
	let anchor: string | null = null;
	// With only one vault the name would say nothing.
	const vaultName = (id: string) =>
		store.vaults.length > 1 && !props.inVault
			? store.vaults.find((v) => v.id === id)?.name
			: undefined;

	const pick = (id: string, mode: 'toggle' | 'range') => {
		const next = nextSelection(
			props.picked ?? [],
			anchor,
			props.entries.map((e) => e.id),
			id,
			mode
		);
		anchor = next.anchor;
		emit('update:picked', next.selected);
	};
	// Ctrl/Cmd or Shift with a click selects instead of opening.
	function click(event: MouseEvent, id: string) {
		if (!props.picked) return;
		const range = event.shiftKey;
		if (!range && !event.ctrlKey && !event.metaKey) return;
		event.preventDefault();
		pick(id, range ? 'range' : 'toggle');
	}
	// Shift+click on the box: browsers drop it, or its Shift, on the way from
	// the label to the box.
	function clickBox(event: MouseEvent, id: string) {
		if (!event.shiftKey || !(event.target as HTMLElement).closest('label'))
			return;
		event.preventDefault();
		event.stopPropagation();
		pick(id, 'range');
	}
	const links = () => [
		...(list.value?.querySelectorAll<HTMLElement>('li[data-id] a') ?? []),
	];
	// Space toggles the focused entry, arrows move (with Shift selecting),
	// Ctrl/Cmd+A selects all, Escape none.
	function key(event: KeyboardEvent) {
		if (!props.picked) return;
		const row = (event.target as HTMLElement).closest<HTMLElement>(
			'li[data-id]'
		);
		const id = row?.dataset.id;
		const onLink = (event.target as HTMLElement).tagName === 'A';
		if (
			(event.ctrlKey || event.metaKey) &&
			event.key.toLowerCase() === 'a'
		) {
			event.preventDefault();
			emit(
				'update:picked',
				props.entries.map((e) => e.id)
			);
		} else if (event.key === 'Escape' && props.picked.length) {
			emit('update:picked', []);
		} else if (id && onLink && event.key === ' ') {
			event.preventDefault();
			pick(id, 'toggle');
		} else if (
			id &&
			(event.key === 'ArrowDown' || event.key === 'ArrowUp')
		) {
			event.preventDefault();
			const all = links();
			const at = all.findIndex((a) => row?.contains(a));
			const next = all[at + (event.key === 'ArrowDown' ? 1 : -1)];
			if (!next) return;
			next.focus();
			if (event.shiftKey) {
				anchor ??= id;
				pick(
					next.closest<HTMLElement>('li[data-id]')!.dataset.id!,
					'range'
				);
			}
		}
	}
	// The picked entries go along if the dragged one is among them.
	function drag(event: DragEvent, id: string) {
		const ids = props.picked?.includes(id) ? props.picked : [id];
		event.dataTransfer?.setData(DRAG_TYPE, JSON.stringify(ids));
		if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
	}
</script>

<template>
	<ul
		ref="list"
		:aria-label="t('vault.listLabel')"
		class="flex flex-col gap-0.5 px-2 pb-3"
		@keydown="key"
	>
		<!-- Shift+click must not select text. -->
		<li
			v-for="entry in entries"
			:key="entry.id"
			:data-id="entry.id"
			:data-picked="isPicked.has(entry.id) || undefined"
			class="group relative rounded-md"
			:class="{
				'bg-bg-2 ring-1 ring-inset ring-line-strong': isPicked.has(
					entry.id
				),
			}"
			@mousedown.shift="picked && $event.preventDefault()"
			@click.capture="clickBox($event, entry.id)"
		>
			<Checkbox
				v-if="picked"
				class="absolute start-2 top-1/2 z-1 size-10 -translate-y-1/2 items-center justify-center"
				:class="
					!boxes &&
					'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 has-focus-visible:opacity-100'
				"
				data-testid="item-pick"
				:checked="isPicked.has(entry.id)"
				:aria-label="
					t('bulk.pick', {
						title: entry.item.title || t('vault.untitled'),
					})
				"
				@update:checked="pick(entry.id, 'toggle')"
			/>
			<RouterLink
				:to="{ name: 'item', params: { id: entry.id } }"
				:aria-current="entry.id === selected ? 'true' : undefined"
				class="flex min-w-0 items-center gap-3 rounded-md p-2 transition-colors not-aria-[current=true]:hover:bg-line/60 aria-[current=true]:bg-line"
				draggable="true"
				@click="click($event, entry.id)"
				@dragstart="drag($event, entry.id)"
			>
				<ItemAvatar
					:type="entry.item.type"
					:title="entry.item.title"
					:icon="itemIcon(entry.item)"
					:class="
						picked &&
						(boxes
							? 'opacity-0'
							: 'group-hover:opacity-0 group-has-[input:focus-visible]:opacity-0')
					"
				/>
				<span class="flex min-w-0 grow flex-col">
					<span
						data-testid="item-title"
						class="truncate font-medium"
						:title="entry.item.title"
						>{{ entry.item.title || t('vault.untitled') }}</span
					>
					<span
						class="truncate text-sm text-muted"
						:title="subtitle(entry.item)"
						>{{ subtitle(entry.item) }}</span
					>
					<SharedOrigin v-if="origin" :id="entry.id" />
				</span>
				<span
					class="flex shrink-0 flex-col items-end gap-0.5 text-xs text-muted"
				>
					<span
						v-if="vaultName(entry.vaultId)"
						data-testid="item-vault"
						class="max-w-28 truncate"
						:title="vaultName(entry.vaultId)"
						>{{ vaultName(entry.vaultId) }}</span
					>
					<span class="flex items-center gap-1">
						<Badge
							v-if="store.shared.has(entry.id)"
							variant="info"
							data-testid="item-shared"
							>{{ t('itemShare.badge') }}</Badge
						>
						<ShieldAlert
							v-if="health.notices.get(entry.id)?.size"
							class="size-3.5 text-danger"
							role="img"
							:aria-label="t('vault.leaked')"
						/>
						<Star
							v-if="store.metas.get(entry.id)?.favorite"
							class="size-3.5"
							role="img"
							:aria-label="t('organize.favorite')"
						/>
					</span>
				</span>
			</RouterLink>
		</li>
		<li
			v-for="id in unreadable"
			:key="id"
			data-testid="unreadable-row"
			class="flex items-center justify-between gap-2 rounded-md p-2 text-sm"
		>
			{{ t('vault.unreadable') }}
			<Button
				v-if="trashed"
				variant="secondary"
				size="sm"
				data-testid="unreadable-purge"
				@click="$emit('purge', id)"
				>{{ t('organize.purge') }}</Button
			>
			<Button
				v-else
				variant="secondary"
				size="sm"
				data-testid="unreadable-trash"
				@click="$emit('trash', id)"
				>{{ t('organize.moveToTrash') }}</Button
			>
		</li>
	</ul>
</template>
