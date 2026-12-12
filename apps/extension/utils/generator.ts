import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { PASSWORD_DEFAULTS } from '@wirevault/ui/generatorDefaults';
import { ownFrame, pagesOf, siteOf, type Checks } from './candidates';
import { tabSecrets } from './tabSecrets';

/// Background: the password generator of registration and new-password
/// fields. It remembers what it gave a tab, so that password reaches the
/// question to save although nobody typed it (utils/forms/submit.ts): a page
/// cannot claim another value as generated. Kept in `storage.session`
/// (utils/tabSecrets.ts): it outlasts the service worker, which the browser
/// stops while the user fills the rest of a form.

// From the tab's last generation.
const KEEP_MS = 30 * 60_000;
const given = tabSecrets<{ site: string; at: number; password: string }>(
	'generated'
);
// Generations and what forgets them in the order they came: a lock or a
// closed tab right after a click still forgets its password.
let last: Promise<unknown> = Promise.resolve();
function queue<T>(job: () => Promise<T>): Promise<T> {
	const run = last.then(job);
	last = run.catch(() => {});
	return run;
}

/// A new password for the sender's tab and top site, or null: only in a
/// frame where it could be saved (not a foreign frame).
export function generate(
	sender: Browser.runtime.MessageSender,
	check: Checks
): Promise<string | null> {
	const tabId = sender.tab?.id;
	const site = siteOf(sender);
	return queue(async () => {
		if (
			tabId === undefined ||
			!site ||
			!(await ownFrame(pagesOf(sender), check))
		)
			return null;
		const { value } = await cryptoApi.generatePassword(PASSWORD_DEFAULTS);
		await given.set(tabId, { site, at: Date.now(), password: value });
		return value;
	});
}

/// Whether `password` is what the sender's tab got for its top site. An
/// expired one leaves `storage.session` here.
export function wasGenerated(
	sender: Browser.runtime.MessageSender,
	password: string
): Promise<boolean> {
	const tabId = sender.tab?.id;
	if (tabId === undefined) return Promise.resolve(false);
	return queue(async () => {
		const found = await given.get(tabId);
		if (found && Date.now() - found.at >= KEEP_MS) {
			await given.remove(tabId);
			return false;
		}
		return (
			!!found &&
			found.site === siteOf(sender) &&
			found.password === password
		);
	});
}

/// The tab closed; or a save used up `password`, if it still is the tab's
/// (not one generated meanwhile).
export const forgetGenerated = (tabId: number, password?: string) =>
	queue(async () => {
		if (
			password === undefined ||
			(await given.get(tabId).catch(() => null))?.password === password
		)
			await given.remove(tabId);
	});

/// The vault locked.
export const forgetAllGenerated = () => queue(() => given.clear());
