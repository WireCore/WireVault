import type { EndSession } from '@wirevault/client/stores/session';

// Well below Node's 16 KiB header limit (431); a POST instead meets
// WireCloud's origin check, which refuses same-site deployments (403).
export const MAX_GET_URL = 8000;

/// Ends the WireCloud session: goes to the GET address, or posts a hidden
/// form when the ID token makes the address longer than MAX_GET_URL.
export function postEndSession({ endpoint, params }: EndSession) {
	const url = new URL(endpoint);
	// The endpoint's own query goes as fields too: the end-session route
	// reads a POST's body only. The params win over a field of the same name.
	const fields = { ...Object.fromEntries(url.searchParams), ...params };
	for (const [name, value] of Object.entries(params))
		url.searchParams.set(name, value);
	if (url.href.length <= MAX_GET_URL) return window.location.assign(url);
	const form = document.createElement('form');
	form.method = 'post';
	form.action = url.origin + url.pathname;
	form.hidden = true;
	for (const [name, value] of Object.entries(fields)) {
		const input = document.createElement('input');
		input.type = 'hidden';
		input.name = name;
		input.value = value;
		form.append(input);
	}
	document.body.append(form);
	form.submit();
}
