import type { ItemJs } from '@wirevault/core-wasm';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { useItemsStore } from '@wirevault/client/stores/items';
import { fieldsOf, str } from '@wirevault/ui/itemText';
import { touch } from './autoLock';
import {
	candidates,
	fillValues,
	pagesOf,
	preferUser,
	recall,
	type Answer,
} from './candidates';
import { clearClipboardLater, copyText } from './clipboard';
import { onServer } from './session';
import { isHttpDowngrade, opened, urlMatches } from './vault';
import {
	forSlots,
	walletCandidates,
	walletValues,
	type SlotValues,
	type WalletKind,
} from './wallet';

/// Background: the autofill routes of a frame's sign-in form (entries,
/// filling, the one-time code), always for the frame the browser names as
/// the sender, never for what a message says.

export const checks = { urlMatches, isHttpDowngrade };
const hasCode = (item: ItemJs) =>
	fieldsOf(item).some((f) => f.type === 'totp' && str(f));

/// The entries a frame's sign-in form is offered, for the frame the browser
/// names as the sender; for a code field only those with a one-time code.
/// Locked, not connected or failing: nothing, and no error into the page.
/// None on the WireVault web app itself.
export async function answerFrame(
	sender: Browser.runtime.MessageSender,
	code: boolean
): Promise<Answer> {
	try {
		if (await onServer(sender))
			return { state: 'unlocked', candidates: [] };
		if (!(await opened())) return { state: 'locked' };
		const found = await candidates(
			[...useItemsStore().items.values()].filter(
				(e) => !code || hasCode(e.item)
			),
			pagesOf(sender),
			checks
		);
		return {
			state: 'unlocked',
			candidates: preferUser(found, recall(sender)),
		};
	} catch {
		return { state: 'locked' };
	}
}

/// What a frame's script may put into its form: nothing (refused), locked,
/// a login (whether the entry has a one-time code to copy once the frame
/// filled something, copyCode) or a code.
type Filled =
	| Record<string, never>
	| { state: 'locked' }
	| { user: string; password: string; hasCode: boolean }
	| { code: string };

const codeOf = async (totp: string) =>
	totp
		? (
				await cryptoApi
					.totpCode(totp, Math.floor(Date.now() / 1000))
					.catch(() => null)
			)?.code
		: undefined;

// Entry `id`'s values for the sender's frame, if it is one of the frame's
// candidates (fillValues); never on the WireVault web app itself.
async function valuesFor(sender: Browser.runtime.MessageSender, id: unknown) {
	if (await onServer(sender)) return null;
	if (!(await opened())) return 'locked';
	return fillValues(useItemsStore().items, id, pagesOf(sender), checks);
}

/// Only after the user picked entry `id` in the frame (click or shortcut),
/// and only if it is one of the frame's candidates, by the same rules
/// (fillValues). Never the TOTP secret, only the current code.
export async function fillFrame(
	sender: Browser.runtime.MessageSender,
	id: unknown,
	wantsCode: boolean
): Promise<Filled> {
	try {
		const values = await valuesFor(sender, id);
		if (values === 'locked') return { state: 'locked' };
		if (!values) return {};
		void touch();
		if (wantsCode) {
			const code = await codeOf(values.totp);
			return code ? { code } : {};
		}
		return {
			user: values.user,
			password: values.password,
			hasCode: !!values.totp,
		};
	} catch {
		return {};
	}
}

/// After the frame filled entry `id`'s login: its current one-time code into
/// the clipboard, emptied 30 s later; whether it is there. A failed copy
/// does not undo the fill.
export async function copyCode(
	sender: Browser.runtime.MessageSender,
	id: unknown
): Promise<boolean> {
	try {
		const values = await valuesFor(sender, id);
		const code =
			values && values !== 'locked'
				? await codeOf(values.totp)
				: undefined;
		if (!code) return false;
		await copyText(code);
		await clearClipboardLater();
		return true;
	} catch {
		return false;
	}
}

/// The cards or addresses (utils/wallet.ts) a frame's card or address form
/// is offered, for the frame the browser names as the sender. Locked or
/// failing: nothing; none on the WireVault web app itself.
export async function answerWallet(
	sender: Browser.runtime.MessageSender,
	kind: WalletKind
): Promise<Answer> {
	try {
		if (await onServer(sender))
			return { state: 'unlocked', candidates: [] };
		if (!(await opened())) return { state: 'locked' };
		const store = useItemsStore();
		return {
			state: 'unlocked',
			candidates: await walletCandidates(
				store.items.values(),
				store.metas,
				kind,
				pagesOf(sender),
				checks
			),
		};
	} catch {
		return { state: 'locked' };
	}
}

/// Only after the user picked entry `id` in the frame (click or shortcut),
/// and only if it is one of the frame's candidates (walletValues); only
/// what the form's `slots` take.
export async function fillWallet(
	sender: Browser.runtime.MessageSender,
	kind: WalletKind,
	id: unknown,
	slots: unknown
): Promise<SlotValues | { state: 'locked' } | Record<string, never>> {
	try {
		if (await onServer(sender)) return {};
		if (!(await opened())) return { state: 'locked' };
		const store = useItemsStore();
		const values = await walletValues(
			store.items,
			store.metas,
			kind,
			id,
			pagesOf(sender),
			checks
		);
		if (!values) return {};
		void touch();
		return forSlots(values, slots);
	} catch {
		return {};
	}
}

/// After the frame filled entry `id`: it counts as used (the list's order),
/// if it is one of the frame's candidates and not shared with the user.
export async function markUsed(
	sender: Browser.runtime.MessageSender,
	kind: WalletKind,
	id: unknown
) {
	try {
		if ((await onServer(sender)) || !(await opened())) return;
		const store = useItemsStore();
		if (
			typeof id !== 'string' ||
			store.shared.has(id) ||
			!(await walletValues(
				store.items,
				store.metas,
				kind,
				id,
				pagesOf(sender),
				checks
			))
		)
			return;
		await store.setMeta(id, { lastUsedAt: new Date().toISOString() });
	} catch {
		// Only the order of the list.
	}
}
