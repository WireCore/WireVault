import type { PasswordOptionsJs } from '@wirevault/core-wasm';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { ownFrame, pagesOf, siteOf, type Checks } from './candidates';
import { tabSecrets } from './tabSecrets';

/// Background: the password generator of registration and new-password
/// fields. It remembers what it gave a tab, so that password reaches the
/// question to save although nobody typed it (utils/forms/submit.ts): a page
/// cannot claim another value as generated. Kept in `storage.session`
/// (utils/tabSecrets.ts): it outlasts the service worker, which the browser
/// stops while the user fills the rest of a form.

// As the web app's generator opens (@wirevault/ui GeneratorDialog).
const OPTIONS: PasswordOptionsJs = {
	length: 20,
	lower: true,
	upper: true,
	digits: true,
	symbols: true,
	avoidAmbiguous: false,
};

// From the tab's last generation.
const KEEP_MS = 30 * 60_000;
const given = tabSecrets<{ site: string; at: number; password: string }>(
	'generated'
);

/// A new password for the sender's tab and top site, or null: only in a
/// frame where it could be saved (not a foreign frame).
export async function generate(
	sender: Browser.runtime.MessageSender,
	check: Checks
) {
	const tabId = sender.tab?.id;
	const site = siteOf(sender);
	if (
		tabId === undefined ||
		!site ||
		!(await ownFrame(pagesOf(sender), check))
	)
		return null;
	const { value } = await cryptoApi.generatePassword(OPTIONS);
	await given.set(tabId, { site, at: Date.now(), password: value });
	return value;
}

/// Whether `password` is what the sender's tab got for its top site.
export async function wasGenerated(
	sender: Browser.runtime.MessageSender,
	password: string
) {
	const tabId = sender.tab?.id;
	if (tabId === undefined) return false;
	const found = await given.get(tabId);
	return (
		!!found &&
		Date.now() - found.at < KEEP_MS &&
		found.site === siteOf(sender) &&
		found.password === password
	);
}

/// The tab closed, or a save used it up.
export const forgetGenerated = (tabId: number) => given.remove(tabId);

/// The vault locked.
export const forgetAllGenerated = () => given.clear();
