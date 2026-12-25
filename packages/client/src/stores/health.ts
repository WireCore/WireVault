import type { ItemJs } from '@wirevault/core-wasm';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { errorCode } from '../lib/errors';
import {
	checkedFields,
	fetchTwoFactorDirectory,
	findExpiring,
	findReused,
	findStale,
	findTwoFactorHints,
	leakCheck,
	passwordChangedAt,
	staleDays,
	type Expiring,
} from '../lib/health';
import { score } from '../lib/passwordStrength';
import { useItemsStore } from './items';
import { useSessionStore } from './session';

export type HealthResults = {
	leaked: { itemId: string; fieldId: string; count: number }[];
	weak: string[];
	// Groups of item ids that share a password.
	reused: string[][];
	// Values the leak check could not reach (rate limit, upstream error).
	unchecked: number;
	// Dates that passed or come within 30 days.
	expiring: Expiring[];
	// Logins on a site with TOTP support and no TOTP stored.
	twoFactor: string[];
};

const MIN_LENGTH = 8;
const MIN_SCORE = 3;

export const useHealthStore = defineStore('health', () => {
	const results = ref<HealthResults | null>(null);
	const progress = ref({ done: 0, total: 0 });
	const disabled = ref(false);
	const running = ref(false);
	// Leak hits after saving an item: item id → field id → count.
	const notices = ref(new Map<string, Map<string, number>>());
	// When the password of an item last changed, by item id, for the items of
	// vaults with a period that a plain `editedAt` would not show as stale.
	// Kept with the `editedAt` it was computed for: a later save drops it, and
	// it saves the history request on the next run.
	const changedAt = ref(new Map<string, { editedAt: string; at: number }>());
	// Raised by `clear`: a run that was going on meanwhile is discarded.
	let epoch = 0;
	// Aborted by `clear`: ends a rate-limit backoff wait at once.
	let lock = new AbortController();

	function clear() {
		epoch++;
		lock.abort();
		lock = new AbortController();
		results.value = null;
		progress.value = { done: 0, total: 0 };
		disabled.value = false;
		running.value = false;
		notices.value = new Map();
		changedAt.value = new Map();
	}

	/// The password age from the history of each item that has a password, sits
	/// in a vault with a period and was saved within it (an older save is
	/// stale already) and has no age for this `editedAt` yet. One request per
	/// such item, progress shown meanwhile; a failed one keeps `editedAt`, and
	/// a rate limit (`RL`) ends the rest.
	async function passwordAges(mine: number) {
		const store = useItemsStore();
		const todo = [...store.items.values()].filter(
			(e) =>
				!e.deletedAt &&
				e.editedAt &&
				changedAt.value.get(e.id)?.editedAt !== e.editedAt &&
				!findStale([e], Date.now(), staleDays).length &&
				staleDays(e.vaultId) &&
				checkedFields(e).some((f) => f.role === 'password')
		);
		progress.value = { done: 0, total: todo.length };
		for (const e of todo) {
			if (mine !== epoch) return;
			try {
				const at = passwordChangedAt(e, await store.history(e.id));
				if (mine === epoch && at !== undefined)
					changedAt.value.set(e.id, { editedAt: e.editedAt!, at });
			} catch (error) {
				// Locked meanwhile or no history: `editedAt` stays.
				if (errorCode(error) === 'RL') break;
			}
			if (mine === epoch)
				progress.value = {
					done: progress.value.done + 1,
					total: todo.length,
				};
		}
	}

	async function run() {
		if (running.value) return;
		const mine = epoch;
		running.value = true;
		disabled.value = false;
		results.value = null;
		progress.value = { done: 0, total: 0 };
		try {
			const email = useSessionStore().user?.email;
			const entries = [...useItemsStore().items.values()]
				.filter((e) => !e.deletedAt)
				.map((e) => ({ id: e.id, item: e.item }));
			await passwordAges(mine);
			if (mine !== epoch) return;
			const weak: string[] = [];
			for (const e of entries) {
				if (mine !== epoch) return;
				const inputs = [
					e.item.title,
					...e.item.sections.flatMap((s) =>
						s.fields
							.filter(
								(f) =>
									(f.role === 'username' ||
										f.id === 'username') &&
									typeof f.value === 'string' &&
									f.value
							)
							.map((f) => f.value as string)
					),
					...(email ? [email] : []),
				];
				for (const f of checkedFields(e))
					if (
						f.role === 'password' &&
						(f.value.length < MIN_LENGTH ||
							(await score(f.value, inputs)) < MIN_SCORE)
					) {
						if (mine !== epoch) return;
						weak.push(e.id);
						break;
					}
			}
			const reused = [...findReused(entries).values()];
			const fields = entries.flatMap((e) =>
				checkedFields(e).map((f) => ({ ...f, itemId: e.id }))
			);
			const next: HealthResults = {
				leaked: [],
				weak,
				reused,
				unchecked: 0,
				expiring: await findExpiring(entries, Date.now()),
				twoFactor: findTwoFactorHints(
					entries,
					await fetchTwoFactorDirectory()
				),
			};
			let off = false;
			let counts = new Map<string, number | 'unchecked'>();
			try {
				counts = await leakCheck(
					fields.map((f) => f.value),
					{
						isCurrent: () => mine === epoch,
						signal: lock.signal,
						onProgress: (done, total) => {
							if (mine === epoch)
								progress.value = { done, total };
						},
					}
				);
			} catch (error) {
				if (errorCode(error) !== 'B-OFF') throw error;
				off = true;
			}
			if (mine !== epoch) return;
			for (const f of fields) {
				const count = counts.get(f.value);
				if (count === 'unchecked') next.unchecked++;
				else if (count)
					next.leaked.push({
						itemId: f.itemId,
						fieldId: f.fieldId,
						count,
					});
			}
			disabled.value = off;
			results.value = next;
		} finally {
			if (mine === epoch) running.value = false;
		}
	}

	/// "Lange nicht geändert": live items whose password is older than the
	/// period set for their vault. Computed from the store, not part of `run`,
	/// so a changed period shows at once.
	function stale() {
		const live = [...useItemsStore().items.values()].filter(
			(e) => !e.deletedAt
		);
		// Only the ages computed for the item's current save.
		const current = new Map<string, number>();
		for (const e of live) {
			const known = changedAt.value.get(e.id);
			if (known && known.editedAt === e.editedAt)
				current.set(e.id, known.at);
		}
		return findStale(live, Date.now(), staleDays, current);
	}

	/// "Change after exit": live items with a password field that were last
	/// edited before their vault was exposed (someone who could read it lost
	/// access), grouped by vault. Computed from the store, not part of `run`.
	function exposed() {
		const { vaults, items } = useItemsStore();
		const result: { vaultId: string; itemIds: string[] }[] = [];
		for (const v of vaults) {
			if (!v.exposedAt) continue;
			const since = Date.parse(v.exposedAt);
			const itemIds = [...items.values()]
				.filter(
					(e) =>
						e.vaultId === v.id &&
						!e.deletedAt &&
						e.editedAt &&
						Date.parse(e.editedAt) < since &&
						checkedFields(e).some((f) => f.role === 'password')
				)
				.map((e) => e.id);
			if (itemIds.length) result.push({ vaultId: v.id, itemIds });
		}
		return result;
	}

	/// After saving: leak-checks the fields whose value differs from `base` and
	/// remembers the hits for the item view. Never throws.
	async function checkSaved(id: string, saved: ItemJs, base: ItemJs) {
		const mine = epoch;
		try {
			const before = new Map(
				checkedFields({ id, item: base }).map((f) => [
					f.fieldId,
					f.value,
				])
			);
			const changed = checkedFields({ id, item: saved }).filter(
				(f) => before.get(f.fieldId) !== f.value
			);
			if (!changed.length) return;
			const counts = await leakCheck(
				changed.map((f) => f.value),
				{ isCurrent: () => mine === epoch, signal: lock.signal }
			);
			if (mine !== epoch) return;
			const hits = new Map<string, number>();
			for (const f of changed) {
				const count = counts.get(f.value);
				if (typeof count === 'number' && count > 0)
					hits.set(f.fieldId, count);
			}
			if (hits.size) notices.value.set(id, hits);
			else notices.value.delete(id);
		} catch {
			// A failed check must never get in the way of saving.
		}
	}

	return {
		results,
		progress,
		disabled,
		running,
		notices,
		run,
		exposed,
		stale,
		checkSaved,
		clear,
	};
});
