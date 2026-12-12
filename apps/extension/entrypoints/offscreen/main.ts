import { EMPTY_CLIPBOARD, emptyClipboard } from '@@/utils/clipboard';

// Chrome's offscreen document for the clipboard (utils/clipboard.ts).
browser.runtime.onMessage.addListener((message, sender, reply) => {
	if (
		sender.id !== browser.runtime.id ||
		(message as { type?: string } | null)?.type !== EMPTY_CLIPBOARD
	)
		return;
	void emptyClipboard().then(() => reply(true));
	return true;
});
