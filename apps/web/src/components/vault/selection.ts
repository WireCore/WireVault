/// Multi-selection in the item list. `toggle` (Ctrl/Cmd+click, Space) adds
/// or removes one entry and makes it the anchor; `range` (Shift+click,
/// Shift+arrow) selects everything from the anchor to the entry in the
/// list's `order`, replacing the selection. An anchor no longer in the list
/// counts as none.
export function nextSelection(
	selected: string[],
	anchor: string | null,
	order: string[],
	id: string,
	mode: 'toggle' | 'range'
) {
	if (mode === 'toggle')
		return {
			selected: selected.includes(id)
				? selected.filter((s) => s !== id)
				: [...selected, id],
			anchor: id,
		};
	const from = anchor && order.includes(anchor) ? anchor : id;
	const [a, b] = [order.indexOf(from), order.indexOf(id)].sort(
		(x, y) => x - y
	);
	return { selected: order.slice(a, b + 1), anchor: from };
}

/// The drag data of list entries: their ids as JSON.
export const DRAG_TYPE = 'application/x-wirevault-items';

/// The ids a drop carries; nothing for foreign or broken data.
export function droppedIds(event: DragEvent): string[] {
	try {
		const ids: unknown = JSON.parse(
			event.dataTransfer?.getData(DRAG_TYPE) || '[]'
		);
		return Array.isArray(ids)
			? ids.filter((id): id is string => typeof id === 'string')
			: [];
	} catch {
		return [];
	}
}
