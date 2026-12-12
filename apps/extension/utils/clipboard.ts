/// Copied secrets leave the clipboard after 30 s. The popup closes long
/// before, so an alarm wakes the background, which empties it from a
/// document: Firefox's background page, Chrome's offscreen document (a
/// service worker has no clipboard). The background copies a one-time code
/// after filling the same way.

export const CLIPBOARD = 'clipboard';
export const WRITE_CLIPBOARD = 'wirevault:write-clipboard';

/// Popup and background: after a copy.
export const clearClipboardLater = () =>
	browser.alarms.create(CLIPBOARD, { delayInMinutes: 0.5 });

/// In a document of the extension; '' empties the clipboard, whatever it
/// holds now (reading it would need another permission).
export async function writeClipboard(text: string) {
	try {
		await navigator.clipboard.writeText(text);
		return;
	} catch {
		// Not focused (the offscreen document): the copy command instead.
	}
	const put = (event: ClipboardEvent) => {
		event.clipboardData?.setData('text/plain', text);
		event.preventDefault();
	};
	document.addEventListener('copy', put, { once: true });
	document.execCommand('copy');
	document.removeEventListener('copy', put);
}

// The copies in flight: Chrome has one offscreen document, which one copy
// would close under the next.
let queue: Promise<unknown> = Promise.resolve();

/// Background: puts `text` into the clipboard, after the copies before.
export function copyText(text: string) {
	const copy = queue.then(() => copyNow(text));
	queue = copy.catch(() => {});
	return copy;
}

async function copyNow(text: string) {
	if (typeof document !== 'undefined') return writeClipboard(text);
	await browser.offscreen
		.createDocument({
			url: 'offscreen.html',
			reasons: ['CLIPBOARD'],
			justification:
				'Copy a one-time code and empty the clipboard 30 s after copying a secret.',
		})
		// Open already.
		.catch(() => {});
	try {
		await browser.runtime.sendMessage({ type: WRITE_CLIPBOARD, text });
	} finally {
		await browser.offscreen.closeDocument().catch(() => {});
	}
}

/// Background: on the clipboard alarm.
export const clearClipboard = () => copyText('');
