import { expect, test } from 'vitest';
import { DRAG_TYPE, droppedIds, nextSelection } from './selection';

const order = ['a', 'b', 'c', 'd', 'e'];

test('toggle adds and removes one entry and moves the anchor', () => {
	expect(nextSelection([], null, order, 'b', 'toggle')).toEqual({
		selected: ['b'],
		anchor: 'b',
	});
	expect(nextSelection(['b', 'd'], 'b', order, 'b', 'toggle')).toEqual({
		selected: ['d'],
		anchor: 'b',
	});
});

test('range selects from the anchor in list order, both ways, replacing the selection', () => {
	expect(nextSelection(['e'], 'b', order, 'd', 'range')).toEqual({
		selected: ['b', 'c', 'd'],
		anchor: 'b',
	});
	expect(nextSelection(['e'], 'd', order, 'a', 'range')).toEqual({
		selected: ['a', 'b', 'c', 'd'],
		anchor: 'd',
	});
	// Without an anchor, or one that left the list: the entry alone.
	expect(nextSelection([], null, order, 'c', 'range')).toEqual({
		selected: ['c'],
		anchor: 'c',
	});
	expect(nextSelection(['x'], 'x', order, 'c', 'range')).toEqual({
		selected: ['c'],
		anchor: 'c',
	});
});

test('a drop gives only the ids of list drag data', () => {
	const drop = (data: string) =>
		({
			dataTransfer: {
				getData: (t: string) => (t === DRAG_TYPE ? data : ''),
			},
		}) as unknown as DragEvent;
	expect(droppedIds(drop('["a","b"]'))).toEqual(['a', 'b']);
	expect(droppedIds(drop('["a",1,{}]'))).toEqual(['a']);
	expect(droppedIds(drop('{"a":1}'))).toEqual([]);
	expect(droppedIds(drop('not json'))).toEqual([]);
	expect(droppedIds(drop(''))).toEqual([]);
});
