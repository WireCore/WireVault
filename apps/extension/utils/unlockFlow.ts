/// Background: a frame's overlay asked to unlock (the vault was locked when
/// the user opened its list); once unlocked, that frame shows its list.

// The frames that asked to unlock.
// shortcut: in the background's memory only, so a stopped service worker
// forgets them (the user then opens the list again); use storage.session if
// that turns out to happen while unlocking.
const waiting = new Map<number, number>();
// The small window opened last (shortcut: forgotten with the service worker,
// then the next click opens one more).
let unlockWindow: number | undefined;

/// The popup to unlock; where the browser refuses to open it from here
/// (Chrome without a focused window, Firefox outside a user action), the
/// same page in a small window, only one: clicked again, it comes to the
/// front.
export async function openUnlock(sender: Browser.runtime.MessageSender) {
	const tabId = sender.tab?.id;
	if (tabId === undefined || sender.frameId === undefined) return;
	waiting.set(tabId, sender.frameId);
	try {
		await browser.action.openPopup();
		return;
	} catch {
		// The window instead.
	}
	if (unlockWindow !== undefined)
		try {
			await browser.windows.update(unlockWindow, { focused: true });
			return;
		} catch {
			// Closed meanwhile.
		}
	unlockWindow = (
		await browser.windows.create({
			url: browser.runtime.getURL('/popup.html'),
			type: 'popup',
			width: 360,
			height: 600,
		})
	)?.id;
}

/// After unlocking: the waiting frames show their list.
export function notifyUnlocked() {
	for (const [tabId, frameId] of waiting)
		void browser.tabs
			.sendMessage(tabId, { type: 'wirevault:unlocked' }, { frameId })
			.catch(() => {});
	waiting.clear();
}

export const forgetWaiting = (tabId: number) => void waiting.delete(tabId);
