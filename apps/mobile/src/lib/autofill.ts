import type { DecryptedItem, Meta } from '@wirevault/client/stores/items';
import type { ItemJs, MatchMode } from '@wirevault/core-wasm';
import { fieldsOf, str } from '@wirevault/ui/itemText';
import { getDomain } from 'tldts';

// The autofill service's rules (global constraints, "Autofill auf fremden
// Apps"), the same as modules/autofill/…/Matching.kt; both run the cases of
// modules/autofill/match-cases.json. A request that reports a web domain (a
// browser, or an app posing as one) only gets logins of that site (eTLD+1,
// as the extension: tldts with private suffixes); an app without one only
// logins that store its `androidapp://<package>`, otherwise the user is
// asked (searches) instead. A browser without a domain gets nothing.

/// What the service saw: the reported domain and scheme, the requesting
/// package, and whether that package is a browser.
export type FillRequest = {
	webDomain?: string | null;
	scheme?: string | null;
	package: string;
	browser: boolean;
};

export type Target =
	| { kind: 'web'; scheme: string; host: string; port: string | null }
	| { kind: 'app'; package: string };

export type UrlField = { value: string; match?: MatchMode | null };

const URL_PARTS =
	// eslint-disable-next-line security/detect-unsafe-regex -- anchored, no nested repetition
	/^([a-z][a-z0-9+.-]*):\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(?::(\d*))?(?:[/?#].*)?$/i;
const DEFAULT_PORT: Record<string, string> = { http: '80', https: '443' };

/// Scheme, host (lower case, no trailing dot) and port (null when default)
/// of an http(s) address; a value without a scheme is https (as the core).
function parse(value: string) {
	const text = value.trim();
	const parts = URL_PARTS.exec(
		/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
	);
	const scheme = parts?.[1].toLowerCase();
	const host = parts?.[2].toLowerCase().replace(/\.$/, '');
	if (!parts || !host || (scheme !== 'http' && scheme !== 'https'))
		return null;
	const port =
		// eslint-disable-next-line security/detect-object-injection -- scheme is http or https here
		parts[3] && parts[3] !== DEFAULT_PORT[scheme] ? parts[3] : null;
	return { scheme, host, port };
}

export function targetOf(request: FillRequest): Target | null {
	if (request.webDomain) {
		const scheme = (request.scheme ?? 'https').toLowerCase();
		if (scheme !== 'http' && scheme !== 'https') return null;
		const page = parse(`${scheme}://${request.webDomain}`);
		return page && { kind: 'web', ...page };
	}
	return request.browser ? null : { kind: 'app', package: request.package };
}

/// Who asks, for the sheet: a request that reports a web domain but does not
/// come from a known browser (the passkeys' privileged list, checked by the
/// service) names the app, as any app can report any domain; null
/// otherwise. The name is the activity's `appName` (label and package,
/// Matching.appName), never the label alone: an app may call itself "Chrome".
export const requester = (
	target: Target,
	request: FillRequest & { knownBrowser?: boolean; appName?: string | null }
) =>
	target.kind === 'web' && !request.knownBrowser
		? request.appName || request.package
		: null;

/// The sheet's title ("Ausfüllen auf …"): a site's host, or an app's safe
/// name with its package (`appName`), never the label alone.
export const sheetSite = (
	target: Target,
	request: { appName?: string | null }
) => (target.kind === 'web' ? target.host : request.appName || target.package);

const isIp = (host: string) =>
	// eslint-disable-next-line security/detect-unsafe-regex -- anchored, a fixed count of groups
	host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host);

/// The registrable domain (private suffixes count), only if it ends the
/// host at a label and is no bare suffix; none for IP addresses.
function registrable(host: string) {
	if (isIp(host)) return null;
	const domain = getDomain(host, { allowPrivateDomains: true });
	return domain?.includes('.') &&
		(host === domain || host.endsWith(`.${domain}`))
		? domain
		: null;
}

const appOf = (value: string) =>
	/^androidapp:\/\/([^/?#\s]+)\/?$/i.exec(value.trim())?.[1];

function fits(target: Target, url: UrlField) {
	const mode = url.match ?? 'domain';
	if (mode === 'never' || mode === 'regex') return false;
	if (target.kind === 'app') return appOf(url.value) === target.package;
	const entry = parse(url.value);
	if (!entry) return false;
	// An https entry never goes to an http page (the extension asks).
	if (entry.scheme === 'https' && target.scheme === 'http') return false;
	if (mode === 'host')
		return entry.host === target.host && entry.port === target.port;
	if (entry.host === target.host) return true;
	const site = registrable(entry.host);
	return !!site && site === registrable(target.host);
}

/// A "never" URL names the requesting app, or its host whatever the port:
/// Chrome reports the domain without one, and vetoing too much is the safe
/// side.
export function vetoed(target: Target, urls: UrlField[]) {
	return urls.some(
		(u) =>
			u.match === 'never' &&
			(target.kind === 'app'
				? appOf(u.value) === target.package
				: parse(u.value)?.host === target.host)
	);
}

/// Whether a login with these URL fields may be filled for `target`: one
/// fits, and it is not `vetoed`.
export function allowed(target: Target | null, urls: UrlField[]) {
	if (!target || vetoed(target, urls)) return false;
	return urls.some((u) => fits(target, u));
}

export const urlsOf = (item: ItemJs): UrlField[] =>
	fieldsOf(item)
		.filter((f) => f.type === 'url' && str(f))
		.map((f) => ({ value: str(f), match: f.match ?? null }));

const logins = (items: Iterable<DecryptedItem>) =>
	[...items].filter((e) => !e.deletedAt && e.item.type === 'login');

/// The sheet's list (M-Autofill): the matching logins, the last used first,
/// then by title. `all`: every login not vetoed for the target (an app
/// without a match, searched).
export function matchesFor(
	target: Target,
	items: Iterable<DecryptedItem>,
	metas: Map<string, Meta>,
	all = false
) {
	const used = (e: DecryptedItem) =>
		Date.parse(metas.get(e.id)?.lastUsedAt ?? '') || 0;
	return logins(items)
		.filter((e) =>
			all
				? !vetoed(target, urlsOf(e.item))
				: allowed(target, urlsOf(e.item))
		)
		.sort(
			(a, b) =>
				used(b) - used(a) || a.item.title.localeCompare(b.item.title)
		);
}

/// What filling a login puts into the form, and its TOTP secret (the code
/// goes to the clipboard).
export function fillOf(item: ItemJs) {
	const fields = fieldsOf(item);
	const role = (name: string) =>
		str(
			fields.find((f) => f.role === name) ??
				fields.find((f) => f.id === name)
		);
	return {
		username: role('username'),
		password: role('password'),
		totp: str(fields.find((f) => f.type === 'totp' && str(f))),
	};
}

/// The login the service hands over after "Speichern" in the system's
/// dialog (or "Neu anlegen" in the sheet), for M-Neu.
export type Saved = {
	title: string;
	url: string;
	username?: string | null;
	password?: string | null;
};

/// A new login's draft with the handed-over values: title, user name,
/// password and the first URL field.
export function applySaved(item: ItemJs, saved: Saved) {
	item.title ||= saved.title;
	let url = false;
	for (const f of fieldsOf(item)) {
		if (f.role === 'username' || f.id === 'username')
			f.value ||= saved.username ?? '';
		else if (f.role === 'password' || f.id === 'password')
			f.value ||= saved.password ?? '';
		else if (f.type === 'url' && !url) {
			f.value ||= saved.url;
			url = true;
		}
	}
	return item;
}
