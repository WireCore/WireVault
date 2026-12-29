import type { ItemJs } from '@wirevault/core-wasm';
import { afterEach, expect, test } from 'vitest';
import { pendingInput, takePending } from './pendingInput';

afterEach(() => pendingInput.clear());

const item = () =>
	({
		sections: [
			{
				fields: [
					{ id: 'key', type: 'sshKey', value: { publicKey: '' } },
					{ id: 'notes', type: 'multiline', value: 'kept' },
				],
			},
		],
	}) as unknown as ItemJs;

test('a pasted key goes into the item that is saved', async () => {
	const draft = item();
	pendingInput.set('key', () => Promise.resolve({ publicKey: 'ssh-a' }));
	expect(await takePending(draft)).toBe(true);
	expect(draft.sections[0].fields.map((f) => f.value)).toEqual([
		{ publicKey: 'ssh-a' },
		'kept',
	]);
});

test('a key that cannot be read stops the save', async () => {
	pendingInput.set('key', () => Promise.resolve(null));
	expect(await takePending(item())).toBe(false);
});
