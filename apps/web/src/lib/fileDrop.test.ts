import { expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import FilePick from '../send/FilePick.vue';
import { refuseStrayFiles } from './fileDrop';

const drag = (type: string, types: string[], files: File[] = []) => {
	const event = new Event(type, { bubbles: true, cancelable: true });
	const dataTransfer = { types, files, dropEffect: 'copy' };
	return Object.assign(event, { dataTransfer });
};

test('a dropped file is taken, any other drag is left alone', async () => {
	const w = mount(FilePick, {
		props: { modelValue: null, prompt: 'Choose', other: 'Other', drop: '' },
	});
	const text = drag('drop', ['text/plain']);
	(w.element as HTMLElement).dispatchEvent(text);
	expect(text.defaultPrevented).toBe(false);
	expect(w.emitted('update:modelValue')).toBeUndefined();

	const over = drag('dragover', ['Files']);
	(w.element as HTMLElement).dispatchEvent(over);
	// Without it the browser would open the file.
	expect(over.defaultPrevented).toBe(true);
	const file = new File(['x'], 'a.txt');
	const drop = drag('drop', ['Files'], [file]);
	(w.element as HTMLElement).dispatchEvent(drop);
	expect(drop.defaultPrevented).toBe(true);
	expect(w.emitted('update:modelValue')).toEqual([[file]]);
});

test('a file beside every target is refused, a target keeps its own effect', () => {
	refuseStrayFiles();
	const stray = drag('dragover', ['Files']);
	document.body.dispatchEvent(stray);
	expect(stray.defaultPrevented).toBe(true);
	expect(stray.dataTransfer.dropEffect).toBe('none');

	const entry = drag('dragover', ['text/plain']);
	document.body.dispatchEvent(entry);
	expect(entry.defaultPrevented).toBe(false);

	const taken = drag('dragover', ['Files']);
	document.body.addEventListener('dragover', (e) => e.preventDefault(), {
		once: true,
	});
	document.body.dispatchEvent(taken);
	expect(taken.dataTransfer.dropEffect).toBe('copy');
});
