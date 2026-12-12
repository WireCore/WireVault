import { getDomain } from 'tldts';
import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
import { errorCode } from '@wirevault/client/lib/errors';
import { uuidv7 } from '@wirevault/client/lib/uuid';
import { canWrite, targetVault } from '@wirevault/client/model';
import { fieldsOf } from '@wirevault/ui/itemText';
import { touch } from './autoLock';
import { candidates, pagesOf, type Checks } from './candidates';
import { idbItem } from './idb';
import { withValues, type Store } from './saving';
import {
	createCredential,
	getAssertion,
	readRequest,
	type PageAnswer,
	type PasskeyValue,
} from './webauthn';

/// Background: the vault's passkeys for a page's WebAuthn call
/// (entrypoints/passkey-*.content.ts). The origin comes from the browser's
/// `sender`, never from the page; keys are made and used here only, and
/// only after the user's trusted click in the overlay. Anything WireVault
/// does not take goes to the browser's own implementation.

/// The question in the overlay: no key, no other entry content.
export type PasskeyAsk = (
	| {
			kind: 'create';
			user: string;
			// The entries it may go into, besides a new one.
			targets: { id: string; title: string; user: string }[];
	  }
	| {
			kind: 'get';
			passkeys: { id: string; user: string; title: string }[];
	  }
	// The vault holds one of the excluded credentials: said only after the
	// user's click (no silent probe for a page).
	| { kind: 'exists' }
) & {
	host: string;
	// Saving was refused (WC-SUS …): nothing was stored.
	error?: { code: string; details?: unknown };
};
/// After the click: the answer for the page, or the refused save.
export type PasskeyDone =
	PageAnswer | { failed: NonNullable<PasskeyAsk['error']> };
/// The vault's items store while unlocked, else null.
export type OpenVault = () => Promise<Store | null>;

const BROWSER = { browser: true } as const;
const REFUSED = { error: 'NotAllowedError' };
const MAX_PASSKEYS = 8;
/// The choice of a new entry in the save question.
export type NewEntry = 'new';
const NEW_ENTRY: NewEntry = 'new';

/// The frame's origin and the request's rpId, if WireVault may answer:
/// 'browser' for a frame not of its top page's origin (or opaque),
/// 'refused' for an rpId that is neither the frame's host nor a registrable
/// suffix of it (never a public suffix): WireVault never signs for it.
export function relyingParty(
	sender: Browser.runtime.MessageSender,
	rpId: string | null
) {
	const pages = pagesOf(sender).map((page) => new URL(page));
	const [frame, top = frame] = pages;
	if (!frame || frame.origin !== top.origin) return 'browser';
	const host = frame.hostname;
	const id = rpId ?? host;
	const site = getDomain(host, { allowPrivateDomains: true });
	const fits =
		id === host ||
		(!!site &&
			host.endsWith(`.${id}`) &&
			(id === site || id.endsWith(`.${site}`)));
	return fits ? { origin: frame.origin, rpId: id, host } : 'refused';
}

// Settings for the popup, in the extension's IndexedDB (utils/idb.ts).
const enabled = idbItem<boolean>('passkeys');
const offHosts = idbItem<string[]>('passkeysOff');

/// "Passkeys mit WireVault", on unless switched off.
export const passkeysOn = async () => (await enabled.getValue()) ?? true;
export const setPasskeysOn = (on: boolean) => enabled.setValue(on);
/// The hosts where the browser answers.
export const passkeysOff = async () => (await offHosts.getValue()) ?? [];
/// "Never on this site", after the user's click in the sender's question.
export async function switchOff(sender: Browser.runtime.MessageSender) {
	const [page] = pagesOf(sender);
	if (!page) return;
	const { hostname } = new URL(page);
	const hosts = await passkeysOff();
	if (!hosts.includes(hostname))
		await offHosts.setValue([...hosts, hostname]);
}
export const switchOn = async (host: string) =>
	offHosts.setValue((await passkeysOff()).filter((h) => h !== host));

const passkeysIn = (item: ItemJs) =>
	fieldsOf(item).filter((f) => f.type === 'passkey');
const valueOf = (f: FieldJs) => f.value as PasskeyValue;

// The vault's passkeys for `rpId`; with `ids`, only those.
function passkeysFor(store: Store, rpId: string, ids: string[]) {
	return [...store.items.values()]
		.filter((e) => !e.deletedAt)
		.flatMap((entry) =>
			passkeysIn(entry.item).map((f) => ({ entry, value: valueOf(f) }))
		)
		.filter(
			({ value }) =>
				value?.rpId === rpId &&
				(!ids.length || ids.includes(value.credentialId))
		);
}

// The checks before any question; the request, its relying party and the
// vault, or the answer for the page.
async function prepare(
	sender: Browser.runtime.MessageSender,
	raw: unknown,
	vault: OpenVault,
	check: Checks
) {
	const request = readRequest(raw);
	if (!request) return REFUSED;
	const rp = relyingParty(sender, request.rpId);
	// A foreign rpId: the browser checks it itself (Related Origin Requests).
	if (
		rp === 'browser' ||
		rp === 'refused' ||
		!(await passkeysOn()) ||
		(await passkeysOff()).includes(rp.host) ||
		(request.type === 'create' &&
			request.algs.length > 0 &&
			!request.algs.includes(-7))
	)
		return BROWSER;
	const store = await vault();
	if (!store) return BROWSER;
	if (request.type === 'get') {
		const found = passkeysFor(store, rp.rpId, request.allow);
		if (!found.length) return BROWSER;
		const ask: PasskeyAsk = {
			kind: 'get',
			host: rp.host,
			passkeys: found.map(({ entry, value }) => ({
				id: value.credentialId,
				user: value.userName,
				title: entry.item.title,
			})),
		};
		return { request, rp, store, ask };
	}
	if (
		request.exclude.length &&
		passkeysFor(store, rp.rpId, request.exclude).length
	) {
		const ask: PasskeyAsk = { kind: 'exists', host: rp.host };
		return { request, rp, store, ask };
	}
	if (!targetVault(store.vaults)) return BROWSER;
	// The entries that fit the page by the rules of filling (no https entry
	// on an http page), writable, with room for one more passkey.
	const targets = (
		await candidates(store.items.values(), pagesOf(sender), check)
	)
		.filter((c) => {
			const e = store.items.get(c.id)!;
			return (
				!c.downgrade &&
				canWrite(store.vaults, e.vaultId) &&
				passkeysIn(e.item).length < MAX_PASSKEYS
			);
		})
		.map(({ id, title, user }) => ({ id, title, user }));
	const ask: PasskeyAsk = {
		kind: 'create',
		host: rp.host,
		user: request.user.name,
		targets,
	};
	return { request, rp, store, ask };
}

/// The question for a page's call (`raw`, from the relay), or the answer
/// that needs none.
export async function askPasskey(
	sender: Browser.runtime.MessageSender,
	raw: unknown,
	vault: OpenVault,
	check: Checks
): Promise<PasskeyAsk | PageAnswer> {
	const ready = await prepare(sender, raw, vault, check);
	return 'ask' in ready ? ready.ask : ready;
}

const withPasskey = (item: ItemJs, value: PasskeyValue): ItemJs => ({
	...item,
	sections: item.sections.map((s, i) =>
		i
			? s
			: {
					...s,
					fields: [
						...s.fields,
						{
							id: uuidv7(),
							type: 'passkey',
							role: null,
							label: null,
							value,
						},
					],
				}
	),
});

// The confirmations in progress, by frame (the relay runs one call at a
// time): the page's abort stops a save that has not begun.
const confirming = new Map<string, AbortController>();
const frameOf = (sender: Browser.runtime.MessageSender) =>
	`${sender.tab?.id}:${sender.frameId}`;
/// The page aborted its call (signal or timeout) in the sender's frame.
export const abortPasskey = (sender: Browser.runtime.MessageSender) =>
	confirming.get(frameOf(sender))?.abort();

/// After the user's trusted click on `choice` (an entry or NEW_ENTRY for
/// create, a credential id for get): the request is checked again, then
/// the key is made and saved, or used. A choice not offered: the browser.
export async function confirmPasskey(
	sender: Browser.runtime.MessageSender,
	raw: unknown,
	choice: unknown,
	vault: OpenVault,
	check: Checks
): Promise<PasskeyDone> {
	const frame = frameOf(sender);
	const call = new AbortController();
	confirming.set(frame, call);
	try {
		return await confirm(sender, raw, choice, vault, check, call.signal);
	} finally {
		if (confirming.get(frame) === call) confirming.delete(frame);
	}
}

async function confirm(
	sender: Browser.runtime.MessageSender,
	raw: unknown,
	choice: unknown,
	vault: OpenVault,
	check: Checks,
	aborted: AbortSignal
): Promise<PasskeyDone> {
	const ready = await prepare(sender, raw, vault, check);
	if (!('ask' in ready)) return ready;
	const { request, rp, store, ask } = ready;
	if (request.type === 'get') {
		const chosen = passkeysFor(store, rp.rpId, request.allow).find(
			(p) => p.value.credentialId === choice
		);
		if (!chosen) return BROWSER;
		void touch();
		// Counter 0, never written back: no history version per sign-in.
		const credential = await getAssertion({
			origin: rp.origin,
			challenge: request.challenge,
			passkey: chosen.value,
		});
		return { credential };
	}
	if (ask.kind === 'exists') {
		void touch();
		return { error: 'InvalidStateError' };
	}
	const target =
		ask.kind === 'create' && ask.targets.find((t) => t.id === choice);
	if (!target && choice !== NEW_ENTRY) return BROWSER;
	void touch();
	const { value, response } = await createCredential({
		rpId: rp.rpId,
		origin: rp.origin,
		challenge: request.challenge,
		user: request.user,
	});
	// Stored before the page gets the answer; not at all once the page gave
	// up (no passkey it never learnt of).
	if (aborted.aborted) return REFUSED;
	try {
		if (target) {
			const entry = store.items.get(target.id)!;
			await store.save(
				{ ...entry, item: withPasskey(entry.item, value) },
				entry.item
			);
		} else {
			const draft = await store.create(
				'login',
				targetVault(store.vaults)
			);
			const item = withPasskey(
				{
					...withValues(draft.item, {
						username: request.user.name,
						url: rp.origin,
					}),
					title: rp.host,
				},
				value
			);
			await store.save({ ...draft, item }, item);
		}
	} catch (error) {
		const details = (error as { body?: { details?: unknown } }).body
			?.details;
		return { failed: { code: errorCode(error) ?? 'generic', details } };
	}
	return { credential: response };
}
