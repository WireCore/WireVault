import { onBeforeUnmount, ref } from 'vue';

/// Copies text for a button that says so: `state` is 'copied' or 'failed' for
/// two seconds (a denied clipboard is no silent rejection), `status` is the
/// text of an `aria-live` region. The timer ends with the component.
export function useCopy(
	text: () => string,
	texts: { copied: string; failed: string }
) {
	const state = ref<'' | 'copied' | 'failed'>('');
	const status = ref('');
	let timer: ReturnType<typeof setTimeout> | undefined;
	async function copy() {
		try {
			await navigator.clipboard.writeText(text());
			state.value = 'copied';
			status.value = texts.copied;
		} catch {
			state.value = 'failed';
			status.value = texts.failed;
		}
		clearTimeout(timer);
		timer = setTimeout(() => {
			state.value = '';
			status.value = '';
		}, 2000);
	}
	onBeforeUnmount(() => clearTimeout(timer));
	return { state, status, copy };
}
