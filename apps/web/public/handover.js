/* global self, setTimeout */
// The service worker of src/lib/handover.ts: keeps the account key of a page
// that is being reloaded, in memory only, until the new page picks it up once
// or the time is over. It handles no requests and caches nothing.
const KEEP_MS = 10_000;
const kept = new Map();

function drop(token) {
	kept.get(token)?.fill(0);
	kept.delete(token);
}

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('message', (event) => {
	const { token, key } = event.data;
	if (key) {
		kept.set(token, key);
		// Keeps the browser from ending the worker while no page is open.
		event.waitUntil(
			new Promise((done) => {
				setTimeout(() => {
					drop(token);
					done();
				}, KEEP_MS);
			})
		);
		return;
	}
	event.ports[0].postMessage(kept.get(token));
	drop(token);
});
