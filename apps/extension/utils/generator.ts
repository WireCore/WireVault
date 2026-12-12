import type { PasswordOptionsJs } from '@wirevault/core-wasm';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { siteOf } from './candidates';

/// Background: the password generator of registration and new-password
/// fields. It remembers what it gave a tab, so that password reaches the
/// question to save although nobody typed it (utils/forms/submit.ts): a page
/// cannot claim another value as generated.

// As the web app's generator opens (@wirevault/ui GeneratorDialog).
const OPTIONS: PasswordOptionsJs = {
	length: 20,
	lower: true,
	upper: true,
	digits: true,
	symbols: true,
	avoidAmbiguous: false,
};

// Like a capture (utils/saving.ts): 2 minutes, per tab, in the background's
// memory only.
const KEEP_MS = 2 * 60_000;
const given = new Map<number, { password: string; site: string; at: number }>();

/// A new password for the sender's tab and top site, or null.
export async function generate(sender: Browser.runtime.MessageSender) {
	const tabId = sender.tab?.id;
	const site = siteOf(sender);
	if (tabId === undefined || !site) return null;
	const { value } = await cryptoApi.generatePassword(OPTIONS);
	given.set(tabId, { password: value, site, at: Date.now() });
	return value;
}

/// Whether `password` is what the sender's tab got for its top site.
export function wasGenerated(
	sender: Browser.runtime.MessageSender,
	password: string
) {
	const tabId = sender.tab?.id;
	const found = tabId === undefined ? undefined : given.get(tabId);
	return (
		!!found &&
		Date.now() - found.at < KEEP_MS &&
		found.site === siteOf(sender) &&
		found.password === password
	);
}

/// The tab closed (`tabId`), or the vault locked (all).
export const forgetGenerated = (tabId?: number) =>
	void (tabId === undefined ? given.clear() : given.delete(tabId));
