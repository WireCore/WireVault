import { createPinia, setActivePinia } from 'pinia';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { useItemsStore } from '@wirevault/client/stores/items';
import { onAlarm, onIdle, touch } from '@@/utils/autoLock';
import {
	answerFrame,
	answerWallet,
	checks,
	copyCode,
	fillFrame,
	fillWallet,
	markUsed,
} from '@@/utils/autofill';
import { forget, ownFrame, pagesOf, remember } from '@@/utils/candidates';
import { CLIPBOARD, clearClipboard } from '@@/utils/clipboard';
import { extras } from '@@/utils/extras';
import {
	forgetAllGenerated,
	forgetGenerated,
	generate,
} from '@@/utils/generator';
import { injectMenu } from '@@/utils/inject';
import {
	capture,
	dismiss,
	forgetCapture,
	forgetCaptures,
	neverHere,
	offerFor,
	pending,
	withdraw,
	write,
	type Offer,
	type Store,
} from '@@/utils/saving';
import {
	abortPasskey,
	askPasskey,
	confirmPasskey,
	switchOff,
} from '@@/utils/passkeys';
import { viaDesktop, watchLock } from '@@/utils/desktop';
import {
	connection,
	onServer,
	receiveConnect,
	receiveHello,
} from '@@/utils/session';
import { forgetWaiting, notifyUnlocked, openUnlock } from '@@/utils/unlockFlow';
import { isUnlocked, watchKey } from '@@/utils/unlocked';
import { isWalletKind } from '@@/utils/wallet';
import {
	lock,
	opened,
	pairWithDesktop,
	pairingWithDesktop,
	startClient,
	sync,
	unlockWithDesktop,
} from '@@/utils/vault';

const SYNC = 'sync';

// The popup's own page (not a content script, not another extension page).
const fromPopup = (sender: Browser.runtime.MessageSender) =>
	!!sender.url?.startsWith(browser.runtime.getURL('/popup.html'));

// While unlocked through the desktop app: its lock locks here too. A
// stopped service worker loses the port; the next start opens it again.
let stopWatching = () => {};
async function watchDesktop(unlocked: boolean) {
	stopWatching();
	stopWatching = () => {};
	if (!unlocked) return void (await viaDesktop.removeValue());
	const current = await connection.getValue();
	if (!current || !(await viaDesktop.getValue())) return;
	stopWatching = await watchLock(current, () => void lock());
}

// Syncing in the background (fulfils key requests, BAUPLAN 6.4); failures
// (offline, a locked vault) wait for the next alarm.
const syncNow = () =>
	sync()
		.then(async (open) => {
			if (!open) await browser.alarms.clear(SYNC);
		})
		.catch(() => {});

// The autofill and passkey scripts run on every page only while the user
// has granted `<all_urls>` (optional, asked in the popup). All come first,
// before the page's own scripts: the passkey scripts before they can keep
// the browser's WebAuthn calls, the autofill script's input recorder before
// they can listen to the user's typing (utils/forms/submit.ts).
const SCRIPTS = (
	[
		{
			id: 'autofill',
			js: ['content-scripts/autofill.js'],
			runAt: 'document_start',
		},
		{
			id: 'passkey-main',
			js: ['content-scripts/passkey-main.js'],
			runAt: 'document_start',
			world: 'MAIN',
		},
		{
			id: 'passkey-relay',
			js: ['content-scripts/passkey-relay.js'],
			runAt: 'document_start',
		},
	] as const
).map((script) => ({
	...script,
	js: [...script.js],
	matches: ['http://*/*', 'https://*/*'],
	allFrames: true,
}));

async function registerScripts() {
	const granted = await browser.permissions.contains({
		origins: ['<all_urls>'],
	});
	const ids = SCRIPTS.map((s) => s.id);
	const registered = new Map(
		(await browser.scripting.getRegisteredContentScripts({ ids })).map(
			(s) => [s.id, s.runAt]
		)
	);
	const missing = SCRIPTS.filter((s) => !registered.has(s.id));
	// Registered by an older version at another time (registrations
	// outlast updates).
	const stale = SCRIPTS.filter(
		(s) => registered.has(s.id) && registered.get(s.id) !== s.runAt
	);
	if (granted) {
		if (missing.length)
			await browser.scripting.registerContentScripts(missing);
		if (stale.length) await browser.scripting.updateContentScripts(stale);
	} else if (registered.size)
		await browser.scripting.unregisterContentScripts({
			ids: [...registered.keys()],
		});
}

// Whether the autofill script shows its overlay in the sender's frame: not
// on the WireVault web app itself, and not in a foreign frame, where
// nothing is offered, generated or saved.
const menuFrame = async (sender: Browser.runtime.MessageSender) =>
	!(await onServer(sender)) && (await ownFrame(pagesOf(sender), checks));

// Whether the frame's registration or change form is offered the
// generator: not in a foreign frame, where nothing could be saved, and not
// on the WireVault web app itself (its master password).
async function generatorFrame(
	sender: Browser.runtime.MessageSender
): Promise<{ state: 'locked' } | { state: 'unlocked'; offered: boolean }> {
	try {
		if (!(await opened())) return { state: 'locked' };
		return {
			state: 'unlocked',
			offered:
				!(await onServer(sender)) &&
				(await ownFrame(pagesOf(sender), checks)),
		};
	} catch {
		return { state: 'locked' };
	}
}

// A new password for that form, after the user's click there
// (utils/generator.ts). Locked: nothing but the state.
async function generateFrame(
	sender: Browser.runtime.MessageSender
): Promise<{ password: string } | { state: 'locked' } | Record<string, never>> {
	try {
		if (await onServer(sender)) return {};
		if (!(await opened())) return { state: 'locked' };
		const password = await generate(sender, checks);
		if (!password) return {};
		void touch();
		return { password };
	} catch {
		return {};
	}
}

// The vault for a passkey call: null while locked (the browser answers).
const unlockedStore = async () => ((await opened()) ? useItemsStore() : null);

// A page's WebAuthn call (utils/passkeys.ts); anything failing goes to the
// browser.
const passkeyFrame = <T>(run: () => Promise<T>) =>
	run().catch(() => ({ browser: true }) as const);

// The question to save what the sender's tab sent at sign-in, for its top
// frame, or after the user's click there the write (utils/saving.ts).
// Locked or failing: no question.
async function offerFrame(
	sender: Browser.runtime.MessageSender,
	ask: (store: Store) => Promise<Offer | null>
): Promise<Offer | null> {
	try {
		if (!(await pending(sender)) || !(await opened())) return null;
		return await ask(useItemsStore());
	} catch {
		return null;
	}
}

export default defineBackground(() => {
	// Nothing in `storage.session` for content scripts (Firefox has no
	// access levels: utils/unlocked.ts seals the key there instead).
	void browser.storage.session
		.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
		.catch(() => {});

	// Content scripts can read `storage.local`: the phase 0 spike kept plain
	// passkeys there, versions before the move to IndexedDB (utils/idb.ts)
	// the token and the offline copy.
	void browser.storage.local
		.remove(['passkeys', 'connection', 'cache'])
		.catch(() => {});

	// The vault opens here from `storage.session` when needed, also after
	// the browser stopped this service worker.
	setActivePinia(createPinia());
	startClient(() =>
		createInProcessBackend(
			new URL('/core_bg.wasm', self.location.href).href,
			extras
		)
	);
	void isUnlocked()
		.then(watchDesktop)
		.catch(() => {});
	watchKey((unlocked) => {
		void watchDesktop(unlocked).catch(() => {});
		if (unlocked) {
			// Every 5 minutes while unlocked, and now.
			void browser.alarms.create(SYNC, { periodInMinutes: 5 });
			void syncNow();
			notifyUnlocked();
		} else {
			void browser.alarms.clear(SYNC);
			void forgetCaptures();
			void forgetAllGenerated().catch(() => {});
		}
	});
	browser.alarms.onAlarm.addListener((alarm) => {
		if (alarm.name === SYNC) void syncNow();
		else if (alarm.name === CLIPBOARD)
			void clearClipboard().catch(() => {});
		else void onAlarm(alarm);
	});
	browser.idle.onStateChanged.addListener((state) => void onIdle(state));
	const scripts = () => void registerScripts().catch(() => {});
	scripts();
	browser.permissions.onAdded.addListener(scripts);
	browser.permissions.onRemoved.addListener(scripts);
	browser.tabs.onRemoved.addListener((tabId) => {
		forget(tabId);
		void forgetCapture(tabId);
		void forgetGenerated(tabId).catch(() => {});
		forgetWaiting(tabId);
	});
	// The shortcut (`commands`, changeable in the browser): the frame with
	// the focus fills or opens its list (sign-in, card or address form).
	browser.commands.onCommand.addListener((command, tab) => {
		if (command === 'fill-login' && tab?.id !== undefined)
			void browser.tabs
				.sendMessage(tab.id, { type: 'wirevault:shortcut' })
				.catch(() => {});
	});
	// Each type has its route; anything else gets no answer.
	browser.runtime.onMessage.addListener((msg: unknown, sender, reply) => {
		if (typeof msg !== 'object' || msg === null) return false;
		const type = (msg as { type?: string }).type;
		if (type === 'wirevault:hello') {
			void receiveHello(sender).then(reply);
			return true;
		}
		if (type === 'wirevault:connect') {
			void receiveConnect(msg, sender).then(reply);
			return true;
		}
		const { id, code, kind, slots } = msg as {
			id?: unknown;
			code?: unknown;
			kind?: unknown;
			slots?: unknown;
		};
		// A card or address form (`kind`), else a sign-in form.
		if (type === 'wirevault:candidates') {
			void (
				isWalletKind(kind)
					? answerWallet(sender, kind)
					: answerFrame(sender, code === true)
			).then(reply);
			return true;
		}
		if (type === 'wirevault:fill') {
			void (
				isWalletKind(kind)
					? fillWallet(sender, kind, id, slots)
					: fillFrame(sender, id, code === true)
			).then(reply);
			return true;
		}
		if (type === 'wirevault:used') {
			if (isWalletKind(kind)) void markUsed(sender, kind, id);
			return false;
		}
		if (type === 'wirevault:copy-code') {
			void copyCode(sender, id).then(reply);
			return true;
		}
		if (type === 'wirevault:generator') {
			void generatorFrame(sender).then(reply);
			return true;
		}
		if (type === 'wirevault:generate') {
			void generateFrame(sender).then(reply);
			return true;
		}
		// The answer: whether the autofill script may show it (menuFrame,
		// not when that fails); the passkey relay uses it everywhere.
		if (type === 'wirevault:menu') {
			void injectMenu(sender)
				.catch(() => {})
				.then(() => menuFrame(sender))
				.then(reply, () => reply(false));
			return true;
		}
		if (type === 'wirevault:unlock') {
			void openUnlock(sender).catch(() => {});
			return false;
		}
		if (type === 'wirevault:submitted') {
			void capture(sender, msg, checks, opened);
			return false;
		}
		if (type === 'wirevault:withdraw') {
			void withdraw(sender, msg);
			return false;
		}
		if (type === 'wirevault:offer') {
			void offerFrame(sender, (store) =>
				offerFor(sender, store, checks)
			).then(reply);
			return true;
		}
		if (type === 'wirevault:save') {
			const { vault } = msg as { vault?: unknown };
			void offerFrame(sender, (store) => {
				void touch();
				return write(sender, vault, id, store, checks);
			}).then(reply);
			return true;
		}
		if (type === 'wirevault:never') {
			void pending(sender)
				.then((kept) => {
					if (kept) void touch();
					return neverHere(sender, id);
				})
				.catch(() => {})
				.then(() => reply(null));
			return true;
		}
		if (type === 'wirevault:dismiss') {
			void dismiss(sender, id);
			return false;
		}
		if (type === 'wirevault:username') {
			remember(sender, (msg as { user?: unknown }).user);
			return false;
		}
		const { request, choice } = msg as {
			request?: unknown;
			choice?: unknown;
		};
		if (type === 'wirevault:passkey') {
			void passkeyFrame(() =>
				askPasskey(sender, request, unlockedStore, checks)
			).then(reply);
			return true;
		}
		if (type === 'wirevault:passkey-confirm') {
			void passkeyFrame(() =>
				confirmPasskey(sender, request, choice, unlockedStore, checks)
			).then(reply);
			return true;
		}
		if (type === 'wirevault:passkey-abort') {
			abortPasskey(sender);
			return false;
		}
		// Pairing with and unlocking through the desktop app run here: its
		// dialog takes the focus and closes the popup, whose port would end.
		if (type === 'wirevault:desktop-pair') {
			if (!fromPopup(sender)) return false;
			// A second start while one runs: told so, the first's code stays.
			if (pairingWithDesktop()) {
				reply({ error: 'DESKTOP_BUSY' });
				return false;
			}
			void pairWithDesktop();
			return false;
		}
		if (type === 'wirevault:desktop-unlock') {
			if (!fromPopup(sender)) return false;
			void unlockWithDesktop().then(
				() => reply({ ok: true }),
				(error: Error) => reply({ error: error.message })
			);
			return true;
		}
		if (type === 'wirevault:passkey-off') {
			void switchOff(sender)
				.catch(() => {})
				.then(() => reply(null));
			return true;
		}
		return false;
	});
});
