import { idbItem } from './idb';

/// The hosts where the user said "never" to the question to save
/// (utils/saving.ts), listed in the popup's settings: in the extension's
/// IndexedDB, not `storage.local` (content scripts could read that list of
/// sites). The extension's pages share the background's IndexedDB.

const never = idbItem<string[]>('never');

export const neverHosts = async () => (await never.getValue()) ?? [];

export const isNever = async (host: string) =>
	(await neverHosts()).includes(host);

export async function addNever(host: string) {
	const hosts = await neverHosts();
	if (!hosts.includes(host)) await never.setValue([...hosts, host]);
}

/// Taken off the list: `host` asks again.
export async function askAgain(host: string) {
	await never.setValue((await neverHosts()).filter((h) => h !== host));
}
