import { ref } from 'vue';

const hasFiles = (event: DragEvent) =>
	!!event.dataTransfer?.types.includes('Files');

/// Makes an element a target for one file: `v-on="on"` on it, `dragging`
/// for its look. Other drags (an entry, text) stay untouched.
export function useFileDrop(take: (file: File) => void) {
	const dragging = ref(false);
	const on = {
		dragover(event: DragEvent) {
			if (!hasFiles(event)) return;
			event.preventDefault();
			dragging.value = true;
		},
		dragleave(event: DragEvent) {
			const to = event.relatedTarget as Node | null;
			if (!(event.currentTarget as Node).contains(to))
				dragging.value = false;
		},
		drop(event: DragEvent) {
			if (!hasFiles(event)) return;
			event.preventDefault();
			dragging.value = false;
			const file = event.dataTransfer?.files[0];
			if (file) take(file);
		},
	};
	return { dragging, on };
}

/// A file dropped beside a target would replace the page, and with it the
/// unlocked vault and unsaved input: the browser refuses it instead.
export function refuseStrayFiles() {
	window.addEventListener('dragover', (event) => {
		if (event.defaultPrevented || !hasFiles(event)) return;
		event.preventDefault();
		event.dataTransfer!.dropEffect = 'none';
	});
}
