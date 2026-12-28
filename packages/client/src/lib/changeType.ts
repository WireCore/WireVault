import type { ChangeTypeTargetJs, FieldJs, ItemJs } from '@wirevault/core-wasm';
import { cryptoApi } from '../crypto/cryptoApi';

/// The item as `target`, with the values of the fields both types have.
/// `lost` are the filled fields of the item the new type has no place for:
/// the caller asks before it takes the result.
export async function changeType(
	item: ItemJs,
	target: ChangeTypeTargetJs
): Promise<{ item: ItemJs; lost: FieldJs[] }> {
	const next = await cryptoApi.changeItemType(item, target);
	// The core collects them in a last section `other` (`other-2` … if the
	// template has one of that name).
	const last = next.sections.at(-1);
	if (
		!last ||
		!/^other(-\d+)?$/.test(last.id) ||
		('template' in target &&
			target.template.sections.some((s) => s.id === last.id))
	)
		return { item: next, lost: [] };
	const source = item.sections.flatMap((s) => s.fields);
	const byId = (id: string) => source.find((f) => f.id === id);
	return {
		item: { ...next, sections: next.sections.slice(0, -1) },
		lost: last.fields
			// An untouched yes/no field is no loss.
			.filter((f) => f.value !== false)
			// Renamed (`url-2`) if the new type uses the id: the item's own.
			.map((f) => byId(f.id) ?? byId(f.id.replace(/-\d+$/, '')) ?? f),
	};
}
