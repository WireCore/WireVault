<script setup lang="ts">
	import { computed, type Component } from 'vue';
	import { Tree, type TreeNode } from '@wirecore/wirelayer-vue';
	import { toTree, type Branch, type Node } from '@wirevault/client/lib/tree';
	import { useNavStore } from './nav';

	/// The folders of a vault or the collections of a group in the sidebar.
	/// The chevron and the arrow keys open a node, its name chooses it.
	const props = defineProps<{
		// The tree's key in the nav store's `open`.
		tree: string;
		nodes: Node[];
		label: string;
		icon: Component;
		kind: 'folder' | 'collection';
		counts: Map<string, number>;
		selected?: string;
	}>();
	const emit = defineEmits<{
		select: [id: string];
		over: [event: DragEvent];
		drop: [event: DragEvent, id: string];
	}>();
	const nav = useNavStore();

	const items = computed(() => {
		// No `children` on the lowest level: an empty list shows a chevron.
		const build = (level: Branch[]): TreeNode[] =>
			level.map((b) => ({
				id: b.id,
				label: b.name,
				children: b.children.length ? build(b.children) : undefined,
			}));
		return build(toTree(props.nodes));
	});
	// The tree has no chevron of its own to click: a click anywhere in the row
	// chooses the node.
	function toggle(event: MouseEvent) {
		const target = event.target as Element;
		if (!target.closest('[data-part=branch-indicator]')) return;
		event.stopPropagation();
		const id =
			target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId;
		if (!id) return;
		const now = nav.open[props.tree] ?? [];
		nav.open[props.tree] = now.includes(id)
			? now.filter((o) => o !== id)
			: [...now, id];
	}
	/// The node whose row, from edge to edge, an entry is dragged over.
	const rowOf = (event: DragEvent) =>
		(event.target as Element).closest<HTMLElement>(
			'[data-part=branch-control], [data-part=item]'
		)?.dataset.value;
	function drop(event: DragEvent) {
		const id = rowOf(event);
		if (id) emit('drop', event, id);
	}
	// Deep levels stop indenting: their names stay readable. Through the
	// parts: the tree does not hand its `classes` on to the rows.
	const rows = [
		'[&_[data-part=branch-control]]:h-9 [&_[data-part=branch-control]]:ps-[calc((min(var(--depth),7)-1)*12px+var(--inset))]',
		'[&_[data-part=item]]:h-9 [&_[data-part=item]]:ps-[calc((min(var(--depth),7)-1)*12px+var(--inset)+24px)]',
		'[&_[data-part=branch-control]:not([data-selected])]:transition-colors [&_[data-part=branch-control]:not([data-selected])]:hover:bg-line/60',
		'[&_[data-part=item]:not([data-selected])]:transition-colors [&_[data-part=item]:not([data-selected])]:hover:bg-line/60',
	];
</script>

<template>
	<!-- `expand-on-click`, `lazy-mount` and `unmount-on-exit` go on to Ark's
	tree: closed levels are not in the page. -->
	<Tree
		:items="items"
		:aria-label="label"
		:selected-value="selected ? [selected] : []"
		:expanded-value="nav.open[tree] ?? []"
		:expand-on-click="false"
		lazy-mount
		unmount-on-exit
		:class="rows"
		@click.capture="toggle"
		@dragover="rowOf($event) && emit('over', $event)"
		@drop="drop"
		@update:expanded-value="(ids: string[]) => (nav.open[tree] = ids)"
		@update:selected-value="
			(ids: string[]) => ids[0] && emit('select', ids[0])
		"
	>
		<template #node="{ node }">
			<span
				:data-testid="`${kind}-${node.id}`"
				class="flex h-full min-w-0 flex-1 items-center gap-2"
				:title="node.label"
				><component
					:is="icon"
					class="size-4 shrink-0 text-muted"
					aria-hidden="true"
				/><span class="min-w-0 truncate">{{ node.label }}</span
				><span
					v-if="counts.get(node.id)"
					class="ms-auto shrink-0 text-xs font-normal text-muted tabular-nums"
					>{{ counts.get(node.id) }}</span
				></span
			>
		</template>
	</Tree>
</template>
