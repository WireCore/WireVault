import type { ItemJs } from '@wirevault/core-wasm';
import { errorCode } from '@wirevault/client/lib/errors';
import { canWrite, targetVault } from '@wirevault/client/model';
import type {
	DecryptedItem,
	useItemsStore,
} from '@wirevault/client/stores/items';
import { fieldsOf, str } from '@wirevault/ui/itemText';
import {
	candidates,
	ownFrame,
	pagesOf,
	siteOf,
	type Checks,
} from './candidates';
import { forgetGenerated, wasGenerated } from './generator';
import { idbItem } from './idb';
import { onServer } from './session';
import { tabSecrets } from './tabSecrets';

/// Background: after a frame's sign-in, registration or change form was
/// sent, the question to save the login or to update the entry of that user
/// name.
/// A page can bring up the question at most: only the user's trusted click
/// in the overlay writes, and what is written comes from the background's
/// memory and the sender the browser names, never from the page.

/// What the question shows: no password, no other entry content.
export type Offer = (
	| {
			kind: 'save';
			// The vaults the user can write to; `vault` is the default.
			vaults: { id: string; name: string }[];
			vault: string;
	  }
	| { kind: 'update' }
) & {
	host: string;
	user: string;
	// The entry changed meanwhile (409): it was read again, asked again.
	changed?: boolean;
	// Refused (WC-SUS, WC-LIM …): nothing was written.
	error?: { code: string; details?: unknown };
};

export type Store = Pick<
	ReturnType<typeof useItemsStore>,
	'items' | 'vaults' | 'create' | 'save'
>;

type Capture = {
	kind: 'login' | 'register' | 'change';
	user: string;
	password: string;
	// The sending frame's pages (pagesOf), its own first.
	pages: string[];
	site: string;
	at: number;
};

// From the last update.
const KEEP_MS = 2 * 60_000;
// Per tab in `storage.session` (utils/tabSecrets.ts): what a page sent
// before it was left is still there when the browser stopped the service
// worker meanwhile.
const captures = tabSecrets<Capture>('capture');
// Changes in the order they came; readers wait for the last (a generated
// password is checked in `storage.session` first).
let capturing: Promise<void> = Promise.resolve();
const queue = (change: () => Promise<unknown>) =>
	(capturing = capturing.then(change).then(
		() => {},
		() => {}
	));

// The hosts the user said "never" for: the extension's IndexedDB, not
// `storage.local` (content scripts could read that list of sites).
const never = idbItem<string[]>('never');

/// Keeps what a frame's form holds for its tab (the content script sends
/// it when the user paused typing and when the form is sent), 2 minutes
/// from the last time. A generated claim that no longer holds (the page
/// changed the field) drops what was kept. Nothing on the WireVault web app
/// itself. Settles once done.
export function capture(
	sender: Browser.runtime.MessageSender,
	message: unknown
) {
	const { kind, user, password, generated } = (message ?? {}) as Record<
		string,
		unknown
	>;
	const tabId = sender.tab?.id;
	const pages = pagesOf(sender);
	const site = siteOf(sender);
	const at = Date.now();
	if (
		tabId === undefined ||
		!site ||
		(kind !== 'login' && kind !== 'register' && kind !== 'change') ||
		typeof user !== 'string' ||
		typeof password !== 'string' ||
		!password ||
		user.length > 256 ||
		password.length > 1024
	)
		return capturing;
	return queue(async () => {
		if (await onServer(sender)) return;
		// Not typed but filled: only the password generated for this tab
		// and site.
		if (
			generated !== undefined &&
			!(await wasGenerated(sender, password).catch(() => false))
		)
			return captures.remove(tabId);
		await captures.set(tabId, {
			kind,
			user: user.trim(),
			password,
			pages,
			site,
			at,
		});
	});
}

/// The page changed a typed password after it was sent: nothing is kept.
export function withdraw(sender: Browser.runtime.MessageSender) {
	const tabId = sender.tab?.id;
	return tabId === undefined
		? capturing
		: queue(() => captures.remove(tabId));
}

/// The tab closed, or the vault locked.
export const forgetCapture = (tabId: number) =>
	queue(() => captures.remove(tabId));
export const forgetCaptures = () => queue(() => captures.clear());

// What the tab kept, for its top frame on the same site.
async function kept(sender: Browser.runtime.MessageSender) {
	await capturing;
	const tabId = sender.tab?.id;
	const found =
		tabId === undefined
			? null
			: await captures.get(tabId).catch(() => null);
	if (!found || Date.now() - found.at >= KEEP_MS) return undefined;
	return sender.frameId === 0 && found.site === siteOf(sender)
		? found
		: undefined;
}

/// Whether the sender's tab kept something to ask about.
export const pending = async (sender: Browser.runtime.MessageSender) =>
	!!(await kept(sender));

const role = (item: ItemJs, name: string) =>
	str(fieldsOf(item).find((f) => f.role === name));

// `values` by field role, or by type for fields without one (url).
export const withValues = (item: ItemJs, values: Record<string, string>) => ({
	...item,
	sections: item.sections.map((s) => ({
		...s,
		fields: s.fields.map((f) => {
			const value = values[f.role ?? f.type];
			return value === undefined ? f : { ...f, value };
		}),
	})),
});

type Decision = { found: Capture; offer: Offer; entry?: DecryptedItem };

// The question for the sender's tab, from what it kept; drops what needs
// none: "never" for the host, a frame the new entry would not fit by the
// rules of filling (a foreign frame), an entry that has this password. A
// change form without a user name updates the site's only entry.
async function decide(
	sender: Browser.runtime.MessageSender,
	store: Store,
	check: Checks
): Promise<Decision | null> {
	const found = await kept(sender);
	if (!found) return null;
	const drop = () => {
		void forgetCapture(sender.tab!.id!);
		return null;
	};
	const { hostname } = new URL(found.pages[0]);
	if ((await never.getValue())?.includes(hostname)) return drop();
	if (!(await ownFrame(found.pages, check))) return drop();
	// Not an https entry from an http page: there anyone on the network
	// could send the form.
	const fitting = (await candidates(store.items.values(), found.pages, check))
		.filter((c) => !c.downgrade)
		.map((c) => store.items.get(c.id)!);
	const same =
		found.kind === 'change' && !found.user
			? fitting.length === 1
				? fitting
				: []
			: fitting.filter((e) => role(e.item, 'username') === found.user);
	if (same.some((e) => role(e.item, 'password') === found.password))
		return drop();
	const shown = { host: hostname, user: found.user };
	if (same.length) {
		const entry = same.find((e) => canWrite(store.vaults, e.vaultId));
		if (!entry) return drop();
		const user = found.user || role(entry.item, 'username');
		return { found, entry, offer: { ...shown, user, kind: 'update' } };
	}
	const vault = targetVault(store.vaults);
	if (!vault) return drop();
	const vaults = store.vaults
		.filter((v) => canWrite(store.vaults, v.id))
		.map(({ id, name }) => ({ id, name }));
	return { found, offer: { ...shown, kind: 'save', vaults, vault } };
}

/// The question for the sender (the tab's top frame), or null.
export const offerFor = async (
	sender: Browser.runtime.MessageSender,
	store: Store,
	check: Checks
) => (await decide(sender, store, check))?.offer ?? null;

// The tabs whose save runs.
const writing = new Set<number>();

/// After the user's trusted click: saves the kept login into `vault` (if
/// offered, else the default) or updates the entry the background found
/// (If-Match, the old version goes to the history). Null when done; else
/// the question again, with what happened. A second click while the tab's
/// save runs writes nothing more.
export function write(
	sender: Browser.runtime.MessageSender,
	vault: unknown,
	store: Store,
	check: Checks
): Promise<Offer | null> {
	const tabId = sender.tab?.id;
	if (tabId === undefined || writing.has(tabId)) return Promise.resolve(null);
	writing.add(tabId);
	return writeOnce(sender, vault, store, check).finally(() =>
		writing.delete(tabId)
	);
}

async function writeOnce(
	sender: Browser.runtime.MessageSender,
	vault: unknown,
	store: Store,
	check: Checks
): Promise<Offer | null> {
	const decided = await decide(sender, store, check);
	if (!decided) return null;
	const { found, offer, entry } = decided;
	try {
		if (entry) {
			const item = withValues(entry.item, { password: found.password });
			await store.save({ ...entry, item }, entry.item, false);
		} else if (offer.kind === 'save') {
			const draft = await store.create(
				'login',
				offer.vaults.find((v) => v.id === vault)?.id ?? offer.vault
			);
			const item = {
				...withValues(draft.item, {
					username: found.user,
					password: found.password,
					url: new URL(found.pages[0]).origin,
				}),
				title: offer.host,
			};
			await store.save({ ...draft, item }, item);
		}
	} catch (error) {
		const code = errorCode(error) ?? 'generic';
		if (code === 'S-CF') {
			const again = await offerFor(sender, store, check);
			return again && { ...again, changed: true };
		}
		const details = (error as { body?: { details?: unknown } }).body
			?.details;
		return { ...offer, error: { code, details } };
	}
	await forgetCapture(sender.tab!.id!);
	// Saved: the generated password is used up.
	await forgetGenerated(sender.tab!.id!);
	return null;
}

/// "Never for this site": the host of what the tab kept asks no more.
export async function neverHere(sender: Browser.runtime.MessageSender) {
	const found = await kept(sender);
	if (!found) return;
	void forgetCapture(sender.tab!.id!);
	const host = new URL(found.pages[0]).hostname;
	const hosts = (await never.getValue()) ?? [];
	if (!hosts.includes(host)) await never.setValue([...hosts, host]);
}

/// The hosts that ask no more, for the popup's settings (the extension's
/// pages share the background's IndexedDB).
export const neverHosts = async () => (await never.getValue()) ?? [];

/// Taken off the list: `host` asks again.
export async function askAgain(host: string) {
	await never.setValue((await neverHosts()).filter((h) => h !== host));
}

/// "Not now".
export async function dismiss(sender: Browser.runtime.MessageSender) {
	if (await kept(sender)) await forgetCapture(sender.tab!.id!);
}
