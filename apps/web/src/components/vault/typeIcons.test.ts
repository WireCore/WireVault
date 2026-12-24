import { expect, test } from 'vitest';
import { h } from 'vue';
import { mount } from '@vue/test-utils';
import { BUILTIN_TYPES } from '@wirevault/ui/itemTypes';
import ItemAvatar from './ItemAvatar.vue';
import { builtinIcon, typeIcon } from './typeIcons';

const paths = (html: string) =>
	(html.match(/<path[^>]*>|<rect[^>]*>/g) ?? []).join('');

test('the list tile and the editor header resolve the same icon for every built-in type', () => {
	for (const type of BUILTIN_TYPES) {
		// The editor header and the chooser use `typeIcon`.
		expect(typeIcon(type)).toBe(builtinIcon(type));
		const tile = mount(ItemAvatar, { props: { type, title: 'Edge' } });
		if (type === 'login') {
			// A login shows the initials.
			expect(tile.text()).toBe('ED');
			continue;
		}
		const icon = mount(() => h(builtinIcon(type)!));
		expect(paths(tile.html())).toBe(paths(icon.html()));
		expect(paths(tile.html())).not.toBe('');
	}
});

test('a custom type keeps the initials in the tile', () => {
	const tile = mount(ItemAvatar, {
		props: { type: 't:abc', title: 'Router' },
	});
	expect(tile.text()).toBe('RO');
});
