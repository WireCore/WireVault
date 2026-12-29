import type { ItemJs } from '@wirevault/core-wasm';

/// What the fields of the edit screen still have to take over before a save
/// (a pasted SSH key), by field id: each resolves to the field's new value,
/// or null if that failed.
export const pendingInput = new Map<string, () => Promise<unknown>>();

/// Takes all of it into `item`; false if one failed, then nothing may be
/// saved: the text would be lost.
export async function takePending(item: ItemJs) {
	for (const field of item.sections.flatMap((s) => s.fields)) {
		const take = pendingInput.get(field.id);
		if (!take) continue;
		const value = await take();
		if (value === null) return false;
		field.value = value;
	}
	return true;
}
