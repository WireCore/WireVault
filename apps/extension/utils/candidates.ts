import { getDomain } from 'tldts';
import type { FieldJs, MatchMode } from '@wirevault/core-wasm';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import { fieldsOf, str, subtitle } from '@wirevault/ui/itemText';

/// Background: which entries a frame's sign-in form is offered (global
/// constraints, "Autofill-Regeln").

/// What a page's content script learns of an entry: enough for a
/// suggestion, never a password, code, passkey or note.
export type Candidate = {
	id: string;
	title: string;
	user: string;
	// On an http page, filling asks first: for an https entry (true), for
	// a regex entry, which does not say its scheme ('regex'), or for an
	// address, which is no site's (utils/wallet.ts, 'http').
	downgrade: boolean | 'regex' | 'http';
};
/// Locked or not connected: nothing.
export type Answer =
	{ state: 'locked' } | { state: 'unlocked'; candidates: Candidate[] };

export type Checks = {
	urlMatches: (
		value: string,
		mode: MatchMode,
		page: string
	) => Promise<boolean>;
	isHttpDowngrade: (value: string, page: string) => Promise<boolean>;
};

/// The pages a frame's entries must fit, as the browser reports the sender,
/// never as a message says: the frame's URL and, in a sub frame, the top
/// page's too. Empty for anything else.
export function pagesOf(sender: Browser.runtime.MessageSender): string[] {
	const frame = sender.url;
	const top = sender.tab?.url;
	if (!frame || !top || sender.tab?.id === undefined) return [];
	try {
		// A sandboxed frame's origin is opaque, whatever its URL says.
		if (
			sender.origin !== undefined &&
			sender.origin !== new URL(frame).origin
		)
			return [];
	} catch {
		return [];
	}
	return sender.frameId === 0 ? [frame] : [frame, top];
}

/// Whether an entry for the frame's own origin (`pages` from pagesOf) would
/// be offered on every page of the frame: never in a foreign frame, so
/// nothing is saved or generated there.
export async function ownFrame(pages: string[], check: Checks) {
	if (!pages.length) return false;
	const { origin } = new URL(pages[0]);
	const fits = await Promise.all(
		pages.map((page) => check.urlMatches(origin, 'domain', page))
	);
	return fits.every(Boolean);
}

/// The readable login entries that fit every page in `pages` (the frame's
/// first).
export async function candidates(
	items: Iterable<DecryptedItem>,
	pages: string[],
	check: Checks
): Promise<Candidate[]> {
	const fit = (fields: FieldJs[], page: string, mode?: MatchMode) =>
		Promise.all(
			fields.map((f) =>
				check.urlMatches(str(f), mode ?? f.match ?? 'domain', page)
			)
		);
	const found = await Promise.all(
		[...items].map(async (e): Promise<Candidate | null> => {
			if (!pages.length || e.deletedAt || e.item.type !== 'login')
				return null;
			const urls = fieldsOf(e.item).filter(
				(f) => f.type === 'url' && str(f)
			);
			const never = urls.filter((f) => f.match === 'never');
			const offered = urls.filter((f) => f.match !== 'never');
			const per = await Promise.all(
				pages.map(async (page) => ({
					// "Never" keeps the entry off its URL's host.
					vetoed: (await fit(never, page, 'host')).some(Boolean),
					fits: await fit(offered, page),
				}))
			);
			if (per.some((p) => p.vetoed || !p.fits.some(Boolean))) return null;
			// A regex does not say which scheme it means: on an http page
			// it asks first too.
			const downgrades = await Promise.all(
				offered
					.filter((_, i) => per[0].fits.at(i))
					.map(async (f) =>
						f.match === 'regex'
							? new URL(pages[0]).protocol === 'http:' && 'regex'
							: await check.isHttpDowngrade(str(f), pages[0])
					)
			);
			return {
				id: e.id,
				title: e.item.title,
				user: subtitle(e.item),
				downgrade:
					downgrades.every(Boolean) &&
					(downgrades.includes(true) || 'regex'),
			};
		})
	);
	return found.filter((c) => c !== null);
}

/// What filling entry `id` puts into a frame, only if it is one of the
/// frame's candidates by the same rules: an id from the page alone gets
/// nothing. `totp` is the secret, for the background's code only.
export async function fillValues(
	items: Map<string, DecryptedItem>,
	id: unknown,
	pages: string[],
	check: Checks
) {
	const entry = typeof id === 'string' ? items.get(id) : undefined;
	if (!entry || !(await candidates([entry], pages, check)).length)
		return null;
	const fields = fieldsOf(entry.item);
	const role = (name: string) => str(fields.find((f) => f.role === name));
	return {
		user: role('username'),
		password: role('password'),
		totp: str(fields.find((f) => f.type === 'totp' && str(f))),
	};
}

const REMEMBER_MS = 5 * 60_000;
// shortcut: in the background's memory only, so a stopped service worker
// forgets it (the second step then offers every entry); use storage.session
// if that turns out to happen between the steps.
const usernames = new Map<number, { user: string; at: number; site: string }>();

/// The top page's site: its registrable domain (private suffixes count, as
/// in matching), so a sign-in may move from accounts.x.test to login.x.test;
/// without one, the host.
export function siteOf(sender: Browser.runtime.MessageSender) {
	const pages = pagesOf(sender);
	if (!pages.length) return undefined;
	const { hostname } = new URL(pages[pages.length - 1]);
	return getDomain(hostname, { allowPrivateDomains: true }) ?? hostname;
}

/// The user name a tab's first step took (multi-step sign-in), for 5
/// minutes and that site only; only from a frame of the top page's origin
/// (a foreign frame could steer the choice).
export function remember(sender: Browser.runtime.MessageSender, user: unknown) {
	const pages = pagesOf(sender);
	const tabId = sender.tab?.id;
	const site = siteOf(sender);
	if (
		tabId === undefined ||
		!site ||
		new URL(pages[0]).origin !== new URL(pages[pages.length - 1]).origin ||
		typeof user !== 'string' ||
		!user.trim() ||
		user.length > 256
	)
		return;
	usernames.set(tabId, { user: user.trim(), at: Date.now(), site });
}

/// The name for a frame of the same tab whose top page is on that site.
export function recall(sender: Browser.runtime.MessageSender) {
	const tabId = sender.tab?.id;
	const kept = tabId === undefined ? undefined : usernames.get(tabId);
	return kept &&
		Date.now() - kept.at < REMEMBER_MS &&
		kept.site === siteOf(sender)
		? kept.user
		: undefined;
}

export const forget = (tabId: number) => void usernames.delete(tabId);

/// Only the entries of the remembered user name, if any has it.
export function preferUser(list: Candidate[], user: string | undefined) {
	const mine = list.filter((c) => c.user === user);
	return mine.length ? mine : list;
}
