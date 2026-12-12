import { WRITE_CLIPBOARD, writeClipboard } from '@@/utils/clipboard';

// Chrome's offscreen document for the clipboard (utils/clipboard.ts), for the
// background only (not a content script).
browser.runtime.onMessage.addListener((message, sender, reply) => {
	const { type, text } =
		(message as { type?: string; text?: unknown } | null) ?? {};
	if (
		sender.id !== browser.runtime.id ||
		sender.tab ||
		type !== WRITE_CLIPBOARD ||
		typeof text !== 'string'
	)
		return;
	void writeClipboard(text).then(() => reply(true));
	return true;
});
