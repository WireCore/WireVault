import { createPinia, setActivePinia } from 'pinia';
import type { ItemJs } from '@wirevault/core-wasm';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { useItemsStore } from '@wirevault/client/stores/items';
import { fieldsOf, str } from '@wirevault/ui/itemText';
import { onAlarm, onIdle, touch } from '@@/utils/autoLock';
import {
	candidates,
	fillValues,
	forget,
	ownFrame,
	pagesOf,
	preferUser,
	recall,
	remember,
	type Answer,
} from '@@/utils/candidates';
import {
	CLIPBOARD,
	clearClipboard,
	clearClipboardLater,
	copyText,
} from '@@/utils/clipboard';
import { extras } from '@@/utils/extras';
import {
	forgetAllGenerated,
	forgetGenerated,
	generate,
} from '@@/utils/generator';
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
import { askPasskey, confirmPasskey, switchOff } from '@@/utils/passkeys';
import { onServer, receiveConnect, receiveHello } from '@@/utils/session';
import { watchKey } from '@@/utils/unlocked';
import {
	isHttpDowngrade,
	opened,
	startClient,
	sync,
	urlMatches,
} from '@@/utils/vault';

const SYNC = 'sync';

// Syncing in the background (fulfils key requests, BAUPLAN 6.4); failures
// (offline, a locked vault) wait for the next alarm.
const syncNow = () =>
	sync()
		.then(async (open) => {
			if (!open) await browser.alarms.clear(SYNC);
		})
		.catch(() => {});

// The autofill and passkey scripts run on every page only while the user
// has granted `<all_urls>` (optional, asked in the popup). The passkey
// scripts come first, before the page's own scripts can keep the browser's
// WebAuthn calls.
const SCRIPTS = (
	[
		{
			id: 'autofill',
			js: ['content-scripts/autofill.js'],
			runAt: 'document_idle',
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
	const registered = new Set(
		(await browser.scripting.getRegisteredContentScripts({ ids })).map(
			(s) => s.id
		)
	);
	const missing = SCRIPTS.filter((s) => !registered.has(s.id));
	if (granted && missing.length)
		await browser.scripting.registerContentScripts(missing);
	else if (!granted && registered.size)
		await browser.scripting.unregisterContentScripts({
			ids: [...registered],
		});
}

const checks = { urlMatches, isHttpDowngrade };
const hasCode = (item: ItemJs) =>
	fieldsOf(item).some((f) => f.type === 'totp' && str(f));

// The entries a frame's sign-in form is offered, for the frame the browser
// names as the sender; for a code field only those with a one-time code.
// Locked, not connected or failing: nothing, and no error into the page.
// None on the WireVault web app itself.
async function answerFrame(
	sender: Browser.runtime.MessageSender,
	code: boolean
): Promise<Answer> {
	try {
		if (await onServer(sender))
			return { state: 'unlocked', candidates: [] };
		if (!(await opened())) return { state: 'locked' };
		const found = await candidates(
			[...useItemsStore().items.values()].filter(
				(e) => !code || hasCode(e.item)
			),
			pagesOf(sender),
			checks
		);
		return {
			state: 'unlocked',
			candidates: preferUser(found, recall(sender)),
		};
	} catch {
		return { state: 'locked' };
	}
}

/// What a frame's script may put into its form: nothing (refused), locked,
/// a login (the one-time code copied, if the entry has one) or a code.
type Filled =
	| Record<string, never>
	| { state: 'locked' }
	| { user: string; password: string; copied: boolean }
	| { code: string };

// Only after the user picked entry `id` in the frame (click or shortcut),
// and only if it is one of the frame's candidates, by the same rules
// (fillValues). Never the TOTP secret, only the current code.
async function fillFrame(
	sender: Browser.runtime.MessageSender,
	id: unknown,
	wantsCode: boolean
): Promise<Filled> {
	try {
		if (await onServer(sender)) return {};
		if (!(await opened())) return { state: 'locked' };
		const values = await fillValues(
			useItemsStore().items,
			id,
			pagesOf(sender),
			checks
		);
		if (!values) return {};
		void touch();
		const code = values.totp
			? (
					await cryptoApi
						.totpCode(values.totp, Math.floor(Date.now() / 1000))
						.catch(() => null)
				)?.code
			: undefined;
		if (wantsCode) return code ? { code } : {};
		// A failed copy does not keep the login out of the form.
		const copied =
			!!code &&
			(await copyText(code)
				.then(clearClipboardLater)
				.then(
					() => true,
					() => false
				));
		return { user: values.user, password: values.password, copied };
	} catch {
		return {};
	}
}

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

// The overlay (Vue, WireLayer) is large; only frames that show it load it.
const MENU = '/content-scripts/inline-menu.js';
function injectMenu(sender: Browser.runtime.MessageSender) {
	const tabId = sender.tab?.id;
	if (tabId === undefined || sender.frameId === undefined)
		return Promise.resolve();
	return browser.scripting
		.executeScript({
			target: { tabId, frameIds: [sender.frameId] },
			files: [MENU],
		})
		.then(() => {});
}

// The frames that asked to unlock: they show their list once unlocked.
// shortcut: in the background's memory only, so a stopped service worker
// forgets them (the user then opens the list again); use storage.session if
// that turns out to happen while unlocking.
const waiting = new Map<number, number>();

// The popup to unlock; where the browser refuses to open it from here
// (Chrome without a focused window, Firefox outside a user action), the
// same page in a small window.
async function openUnlock(sender: Browser.runtime.MessageSender) {
	const tabId = sender.tab?.id;
	if (tabId === undefined || sender.frameId === undefined) return;
	waiting.set(tabId, sender.frameId);
	try {
		await browser.action.openPopup();
	} catch {
		await browser.windows.create({
			url: browser.runtime.getURL('/popup.html'),
			type: 'popup',
			width: 360,
			height: 600,
		});
	}
}

function notifyUnlocked() {
	for (const [tabId, frameId] of waiting)
		void browser.tabs
			.sendMessage(tabId, { type: 'wirevault:unlocked' }, { frameId })
			.catch(() => {});
	waiting.clear();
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
	watchKey((unlocked) => {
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
		waiting.delete(tabId);
	});
	// The shortcut (`commands`, changeable in the browser): the frame with
	// the focus fills or opens its list.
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
		const { id, code } = msg as { id?: unknown; code?: unknown };
		if (type === 'wirevault:candidates') {
			void answerFrame(sender, code === true).then(reply);
			return true;
		}
		if (type === 'wirevault:fill') {
			void fillFrame(sender, id, code === true).then(reply);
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
		// The answer: whether the autofill script may show it (not on the
		// WireVault web app itself); the passkey relay uses it there too.
		if (type === 'wirevault:menu') {
			void injectMenu(sender)
				.catch(() => {})
				.then(() => onServer(sender))
				.then(
					(own) => reply(!own),
					() => reply(true)
				);
			return true;
		}
		if (type === 'wirevault:unlock') {
			void openUnlock(sender).catch(() => {});
			return false;
		}
		if (type === 'wirevault:submitted') {
			void capture(sender, msg);
			return false;
		}
		if (type === 'wirevault:withdraw') {
			void withdraw(sender);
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
				return write(sender, vault, store, checks);
			}).then(reply);
			return true;
		}
		if (type === 'wirevault:never') {
			void pending(sender)
				.then((kept) => {
					if (kept) void touch();
					return neverHere(sender);
				})
				.catch(() => {})
				.then(() => reply(null));
			return true;
		}
		if (type === 'wirevault:dismiss') {
			void dismiss(sender);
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
		if (type === 'wirevault:passkey-off') {
			void switchOff(sender)
				.catch(() => {})
				.then(() => reply(null));
			return true;
		}
		return false;
	});
});
