import type { EndSession } from '@wirevault/client/stores/session';

/// Ends the WireCloud session: posts a hidden form, as a GET address with
/// the ID token can pass WireCloud's 16 KiB header limit (431).
export function postEndSession({ endpoint, params }: EndSession) {
	const form = document.createElement('form');
	form.method = 'post';
	form.action = endpoint;
	form.hidden = true;
	for (const [name, value] of Object.entries(params)) {
		const input = document.createElement('input');
		input.type = 'hidden';
		input.name = name;
		input.value = value;
		form.append(input);
	}
	document.body.append(form);
	form.submit();
}
