/// Copied secrets leave the clipboard after 30 s. The popup closes long
/// before, so an alarm wakes the background, which empties it from a
/// document: Firefox's background page, Chrome's offscreen document (a
/// service worker has no clipboard).

export const CLIPBOARD = 'clipboard';
export const EMPTY_CLIPBOARD = 'wirevault:empty-clipboard';

/// Popup: after a copy.
export const clearClipboardLater = () =>
	browser.alarms.create(CLIPBOARD, { delayInMinutes: 0.5 });

/// In a document of the extension. The clipboard is emptied whatever it
/// holds now (reading it would need another permission).
export async function emptyClipboard() {
	try {
		await navigator.clipboard.writeText('');
		return;
	} catch {
		// Not focused (the offscreen document): the copy command instead.
	}
	const put = (event: ClipboardEvent) => {
		event.clipboardData?.setData('text/plain', '');
		event.preventDefault();
	};
	document.addEventListener('copy', put, { once: true });
	document.execCommand('copy');
	document.removeEventListener('copy', put);
}

/// Background: on the clipboard alarm.
export async function clearClipboard() {
	if (typeof document !== 'undefined') return emptyClipboard();
	await browser.offscreen
		.createDocument({
			url: 'offscreen.html',
			reasons: ['CLIPBOARD'],
			justification: 'Empty the clipboard 30 s after copying a secret.',
		})
		// Open already.
		.catch(() => {});
	try {
		await browser.runtime.sendMessage({ type: EMPTY_CLIPBOARD });
	} finally {
		await browser.offscreen.closeDocument().catch(() => {});
	}
}
