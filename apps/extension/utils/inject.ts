/// Background: the overlay (Vue, WireLayer) is large; only frames that show
/// it load it.
const MENU = '/content-scripts/inline-menu.js';

/// Into the sender's frame (entrypoints/inline-menu.content).
export function injectMenu(sender: Browser.runtime.MessageSender) {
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
