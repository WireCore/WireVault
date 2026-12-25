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
import { addNever, isNever } from './never';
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
	| {
			kind: 'update';
			// The user can write to several vaults: the question keeps the
			// place of the save question's vault choice (the same size).
			several: boolean;
			// A regex entry on an http page (it does not say its scheme):
			// asks again before it updates.
			downgrade?: 'regex';
	  }
) & {
	// The capture asked about: the answer acts on that one only.
	id: string;
	host: string;
	user: string;
	// The user name the form sent (may be empty, then `user` is the entry's):
	// only this one may tell a failed sign-in, or a page could guess the
	// entry's name from the question going away.
	sent: string;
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
	// New with every capture: what a question showed.
	id: string;
	// The frame and its form ("frameId:form"): one capture each.
	slot: string;
};

// From the last update.
const KEEP_MS = 2 * 60_000;
// Per tab in `storage.session` (utils/tabSecrets.ts), the newest last: what
// a page sent before it was left is still there when the browser stopped
// the service worker meanwhile.
const captures = tabSecrets<Capture[]>('capture');
// Reads and changes in the order they came: a lock or a closed tab forgets
// what came before it; readers see what was sent before them.
let last: Promise<unknown> = Promise.resolve();
function queue<T>(job: () => Promise<T>): Promise<T | undefined> {
	const run = last.then(job).catch(() => undefined);
	last = run;
	return run;
}

// The tab's captures within 2 minutes; expired ones leave storage.session.
async function live(tabId: number) {
	const all = (await captures.get(tabId).catch(() => null)) ?? [];
	const kept = all.filter((c) => Date.now() - c.at < KEEP_MS);
	if (kept.length < all.length) await persist(tabId, kept);
	return kept;
}
const persist = (tabId: number, kept: Capture[]) =>
	kept.length ? captures.set(tabId, kept) : captures.remove(tabId);
// The capture of `slot` replaced (or removed: none), now the newest.
async function put(tabId: number, slot: string, capture?: Capture) {
	const others = (await live(tabId)).filter((c) => c.slot !== slot);
	await persist(tabId, capture ? [...others, capture] : others);
}
const slotOf = (sender: Browser.runtime.MessageSender, form: unknown) =>
	`${sender.frameId ?? 0}:${typeof form === 'string' ? form.slice(0, 64) : ''}`;

/// Keeps what a frame's form holds for its tab (the content script sends
/// it while the user types and when the form is sent), 2 minutes from the
/// last time, one per frame and form. Nothing on the WireVault web app
/// itself, nothing while locked, nothing from a foreign frame (the frame
/// rule of filling: no entry would be saved there) and nothing for a host
/// that asks no more. A generated claim that no longer holds (the page
/// changed the field) drops what the form had sent. Settles once done.
export function capture(
	sender: Browser.runtime.MessageSender,
	message: unknown,
	check: Checks,
	unlocked: () => Promise<boolean>
) {
	const { kind, user, password, generated, form } = (message ?? {}) as Record<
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
		return Promise.resolve();
	const slot = slotOf(sender, form);
	return queue(async () => {
		if (
			(await onServer(sender)) ||
			!(await unlocked()) ||
			!(await ownFrame(pages, check)) ||
			(await isNever(new URL(pages[0]).hostname))
		)
			return;
		// Not typed but filled: only the password generated for this tab
		// and site.
		if (
			generated !== undefined &&
			!(await wasGenerated(sender, password).catch(() => false))
		)
			return put(tabId, slot);
		await put(tabId, slot, {
			kind,
			user: user.trim(),
			password,
			pages,
			site,
			at,
			id: crypto.randomUUID(),
			slot,
		});
	});
}

/// The page changed a typed password of that form after it was sent: what
/// it sent is not kept.
export function withdraw(
	sender: Browser.runtime.MessageSender,
	message: unknown
) {
	const tabId = sender.tab?.id;
	const { form } = (message ?? {}) as { form?: unknown };
	return tabId === undefined
		? Promise.resolve()
		: queue(() => put(tabId, slotOf(sender, form)));
}

/// The tab closed, or the vault locked.
export const forgetCapture = (tabId: number) =>
	queue(() => captures.remove(tabId));
export const forgetCaptures = () => queue(() => captures.clear());

// Removes capture `id`, not a newer one that replaced it.
const forget = (tabId: number, id: string) =>
	queue(async () => {
		const all = await live(tabId);
		if (all.some((c) => c.id === id))
			await persist(
				tabId,
				all.filter((c) => c.id !== id)
			);
	});

// What the tab kept for its top frame on the same site: capture `id`, or
// without one the newest.
const kept = (sender: Browser.runtime.MessageSender, id?: unknown) =>
	queue(async () => {
		const tabId = sender.tab?.id;
		if (tabId === undefined || sender.frameId !== 0) return undefined;
		const site = siteOf(sender);
		return (await live(tabId))
			.filter((c) => c.site === site && (id === undefined || c.id === id))
			.at(-1);
	});

/// Whether the sender's tab kept something to ask about.
export const pending = async (sender: Browser.runtime.MessageSender) =>
	!!(await kept(sender));

const role = (item: ItemJs, name: string) =>
	str(fieldsOf(item).find((f) => f.role === name));
// User names as people type them: in any case.
const sameUser = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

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

// The question about capture `id` (else the newest) of the sender's tab;
// drops what needs none: "never" for the host, a frame the new entry would
// not fit by the rules of filling (a foreign frame), an entry of that user
// that has this password, or only https entries of that user on an http
// page (no update over them, no http copy beside them). A change form
// without a user name updates the site's only entry; without a user name
// otherwise, the entry without one.
async function decide(
	sender: Browser.runtime.MessageSender,
	store: Store,
	check: Checks,
	id?: unknown
): Promise<Decision | null> {
	const found = await kept(sender, id);
	if (!found) return null;
	const drop = () => {
		void forget(sender.tab!.id!, found.id);
		return null;
	};
	const { hostname } = new URL(found.pages[0]);
	if (await isNever(hostname)) return drop();
	if (!(await ownFrame(found.pages, check))) return drop();
	const fitting = (
		await candidates(store.items.values(), found.pages, check)
	).map((c) => ({ c, e: store.items.get(c.id)! }));
	const same =
		found.kind === 'change' && !found.user && fitting.length === 1
			? fitting
			: fitting.filter(({ e }) =>
					sameUser(role(e.item, 'username'), found.user)
				);
	if (same.some(({ e }) => role(e.item, 'password') === found.password))
		return drop();
	const shown = {
		id: found.id,
		host: hostname,
		user: found.user,
		sent: found.user,
	};
	const vaults = store.vaults
		.filter((v) => canWrite(store.vaults, v.id))
		.map(({ id, name }) => ({ id, name }));
	if (same.length) {
		// Never an https entry from an http page: there anyone on the
		// network could send the form. A regex entry asks first.
		const writable = same.filter(({ e }) =>
			canWrite(store.vaults, e.vaultId)
		);
		const target =
			writable.find(({ c }) => !c.downgrade) ??
			writable.find(({ c }) => c.downgrade === 'regex');
		if (!target) return drop();
		const user = found.user || role(target.e.item, 'username');
		return {
			found,
			entry: target.e,
			offer: {
				...shown,
				user,
				kind: 'update',
				several: vaults.length > 1,
				...(target.c.downgrade ? { downgrade: 'regex' as const } : {}),
			},
		};
	}
	const vault = targetVault(store.vaults);
	if (!vault) return drop();
	return { found, offer: { ...shown, kind: 'save', vaults, vault } };
}

/// The question for the sender (the tab's top frame), or null.
export const offerFor = async (
	sender: Browser.runtime.MessageSender,
	store: Store,
	check: Checks
) => (await decide(sender, store, check))?.offer ?? null;

// The tabs whose save runs: held until the save answers or fails (the
// network gives up on a server that never answers), never released while it
// may still write.
const writing = new Set<number>();

/// After the user's trusted click on the question about capture `id`:
/// saves it into `vault` (if offered, else the default) or updates the
/// entry the background found (If-Match, the old version goes to the
/// history). Null when done; else the question again, with what happened,
/// or about a newer capture (nothing written then). A second click while
/// the tab's save runs writes nothing more.
export function write(
	sender: Browser.runtime.MessageSender,
	vault: unknown,
	id: unknown,
	store: Store,
	check: Checks
): Promise<Offer | null> {
	const tabId = sender.tab?.id;
	if (tabId === undefined || writing.has(tabId)) return Promise.resolve(null);
	writing.add(tabId);
	return writeOnce(sender, vault, id, store, check).finally(() =>
		writing.delete(tabId)
	);
}

async function writeOnce(
	sender: Browser.runtime.MessageSender,
	vault: unknown,
	id: unknown,
	store: Store,
	check: Checks
): Promise<Offer | null> {
	const decided =
		typeof id === 'string' ? await decide(sender, store, check, id) : null;
	if (!decided) return offerFor(sender, store, check);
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
			return again?.kind === 'update'
				? { ...again, changed: true }
				: again;
		}
		const details = (error as { body?: { details?: unknown } }).body
			?.details;
		return { ...offer, error: { code, details } };
	}
	await forget(sender.tab!.id!, found.id);
	// Saved: the generated password is used up.
	await forgetGenerated(sender.tab!.id!, found.password);
	return null;
}

/// "Never for this site": the host of capture `id` asks no more.
export async function neverHere(
	sender: Browser.runtime.MessageSender,
	id: unknown
) {
	const found = typeof id === 'string' && (await kept(sender, id));
	if (!found) return;
	void forget(sender.tab!.id!, found.id);
	await addNever(new URL(found.pages[0]).hostname);
}

/// "Not now" for capture `id`.
export async function dismiss(
	sender: Browser.runtime.MessageSender,
	id: unknown
) {
	const found = typeof id === 'string' && (await kept(sender, id));
	if (found) await forget(sender.tab!.id!, found.id);
}
