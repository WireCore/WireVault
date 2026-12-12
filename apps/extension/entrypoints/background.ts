// SPIKE (phase 0): throwaway passkey experiment, rebuilt in phase 3
import { storage } from 'wxt/utils/storage';
import {
	createCredential,
	getAssertion,
	fromB64url,
	toB64url,
	type StoredPasskey,
} from '@@/utils/webauthn';
import { createPinia, setActivePinia } from 'pinia';
import type { ItemJs } from '@wirevault/core-wasm';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { useItemsStore } from '@wirevault/client/stores/items';
import { fieldsOf, str } from '@wirevault/ui/itemText';
import { onAlarm, onIdle } from '@@/utils/autoLock';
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
import { receiveConnect } from '@@/utils/session';
import { watchKey } from '@@/utils/unlocked';
import {
	isHttpDowngrade,
	opened,
	startClient,
	sync,
	urlMatches,
} from '@@/utils/vault';

type Request =
	| {
			type: 'create';
			rpId: string;
			origin: string;
			challenge: string;
			userId: string;
			userName: string;
	  }
	| {
			type: 'get';
			rpId: string;
			origin: string;
			challenge: string;
			allowIds: string[];
	  };

const passkeys = storage.defineItem<StoredPasskey[]>('local:passkeys', {
	fallback: [],
});

async function handle(req: Request) {
	if (req.type === 'create') {
		const r = await createCredential({
			rpId: req.rpId,
			origin: req.origin,
			challenge: fromB64url(req.challenge),
			userId: fromB64url(req.userId),
			userName: req.userName,
		});
		await passkeys.setValue([...(await passkeys.getValue()), r.stored]);
		const { x, y } = r.stored.privateKeyJwk;
		const pub = await crypto.subtle.importKey(
			'jwk',
			{ kty: 'EC', crv: 'P-256', x, y },
			{ name: 'ECDSA', namedCurve: 'P-256' },
			true,
			['verify']
		);
		return {
			credentialId: r.stored.credentialId,
			clientDataJSON: toB64url(r.clientDataJSON),
			attestationObject: toB64url(r.attestationObject),
			authenticatorData: toB64url(r.authData),
			publicKeySpki: toB64url(
				new Uint8Array(await crypto.subtle.exportKey('spki', pub))
			),
		};
	}
	const all = await passkeys.getValue();
	const stored = all.find(
		(p) =>
			p.rpId === req.rpId &&
			(!req.allowIds.length || req.allowIds.includes(p.credentialId))
	);
	if (!stored) return { notFound: true };
	const r = await getAssertion({
		rpId: req.rpId,
		origin: req.origin,
		challenge: fromB64url(req.challenge),
		stored,
	});
	await passkeys.setValue(all);
	return {
		credentialId: stored.credentialId,
		clientDataJSON: toB64url(r.clientDataJSON),
		authenticatorData: toB64url(r.authenticatorData),
		signature: toB64url(r.signature),
		userHandle: toB64url(r.userHandle),
	};
}

const SYNC = 'sync';

// Syncing in the background (fulfils key requests, BAUPLAN 6.4); failures
// (offline, a locked vault) wait for the next alarm.
const syncNow = () =>
	sync()
		.then((open) => open || browser.alarms.clear(SYNC))
		.catch(() => {});

const AUTOFILL = 'autofill';

// The autofill script runs on every page only once the user granted
// `<all_urls>` (optional, asked on the first fill).
async function registerAutofill() {
	const granted = await browser.permissions.contains({
		origins: ['<all_urls>'],
	});
	const registered = (
		await browser.scripting.getRegisteredContentScripts({ ids: [AUTOFILL] })
	).length;
	if (granted && !registered)
		await browser.scripting.registerContentScripts([
			{
				id: AUTOFILL,
				matches: ['http://*/*', 'https://*/*'],
				js: ['content-scripts/autofill.js'],
				allFrames: true,
				runAt: 'document_idle',
			},
		]);
	else if (!granted && registered)
		await browser.scripting.unregisterContentScripts({ ids: [AUTOFILL] });
}

const checks = { urlMatches, isHttpDowngrade };
const hasCode = (item: ItemJs) =>
	fieldsOf(item).some((f) => f.type === 'totp' && str(f));

// The entries a frame's sign-in form is offered, for the frame the browser
// names as the sender; for a code field only those with a one-time code.
// Locked, not connected or failing: nothing, and no error into the page.
async function answerFrame(
	sender: Browser.runtime.MessageSender,
	code: boolean
): Promise<Answer> {
	try {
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
		if (!(await opened())) return { state: 'locked' };
		const values = await fillValues(
			useItemsStore().items,
			id,
			pagesOf(sender),
			checks
		);
		if (!values) return {};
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
// generator: not in a foreign frame, where nothing could be saved.
async function generatorFrame(
	sender: Browser.runtime.MessageSender
): Promise<{ state: 'locked' } | { state: 'unlocked'; offered: boolean }> {
	try {
		if (!(await opened())) return { state: 'locked' };
		return {
			state: 'unlocked',
			offered: await ownFrame(pagesOf(sender), checks),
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
		if (!(await opened())) return { state: 'locked' };
		const password = await generate(sender, checks);
		return password ? { password } : {};
	} catch {
		return {};
	}
}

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
	const autofill = () => void registerAutofill().catch(() => {});
	autofill();
	browser.permissions.onAdded.addListener(autofill);
	browser.permissions.onRemoved.addListener(autofill);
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
	browser.runtime.onMessage.addListener((msg: Request, sender, reply) => {
		const type = (msg as { type?: string }).type;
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
		if (type === 'wirevault:menu') {
			void injectMenu(sender)
				.catch(() => {})
				.then(() => reply(true));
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
			void offerFrame(sender, (store) =>
				write(sender, vault, store, checks)
			).then(reply);
			return true;
		}
		if (type === 'wirevault:never') {
			void neverHere(sender)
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
		void handle(msg)
			.catch((e: unknown) => ({ error: String(e) }))
			.then(reply);
		return true; // answer asynchronously (works in Chrome and Firefox)
	});
});
