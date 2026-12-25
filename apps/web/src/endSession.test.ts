import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MAX_GET_URL, postEndSession } from './endSession';

const ENDPOINT = 'https://cloud.example/api/auth/oauth2/end-session';
// The address with a token of `length` characters.
const address = (length: number) =>
	`${ENDPOINT}?id_token_hint=${'x'.repeat(length)}&client_id=wirevault`;
const end = (length: number) => ({
	endpoint: ENDPOINT,
	params: { id_token_hint: 'x'.repeat(length), client_id: 'wirevault' },
});

let assign: ReturnType<typeof vi.fn>;
let submit: ReturnType<typeof vi.spyOn<HTMLFormElement, 'submit'>>;
beforeEach(() => {
	assign = vi.fn();
	vi.stubGlobal('location', { assign });
	submit = vi
		.spyOn(HTMLFormElement.prototype, 'submit')
		.mockImplementation(() => {});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

test('a short ID token goes as the GET address, no form', () => {
	postEndSession(end(800));
	expect(assign).toHaveBeenCalledOnce();
	expect(String(assign.mock.calls[0][0])).toBe(address(800));
	expect(submit).not.toHaveBeenCalled();
	expect(document.querySelector('form')).toBeNull();
});

test('up to MAX_GET_URL characters the address, one more the form', () => {
	const fits = MAX_GET_URL - address(0).length;
	postEndSession(end(fits));
	expect(String(assign.mock.calls[0][0])).toHaveLength(MAX_GET_URL);
	expect(submit).not.toHaveBeenCalled();

	postEndSession(end(fits + 1));
	expect(assign).toHaveBeenCalledOnce();
	expect(submit).toHaveBeenCalledOnce();
});

test('an ID token over 16 KB is posted as a hidden form', () => {
	const token = 'x'.repeat(20_000);
	postEndSession({
		endpoint: ENDPOINT,
		params: { id_token_hint: token, client_id: 'wirevault' },
	});
	expect(assign).not.toHaveBeenCalled();
	const sent = submit.mock.contexts[0] as HTMLFormElement;
	expect(submit).toHaveBeenCalledOnce();
	expect(sent.method).toBe('post');
	expect(sent.action).toBe(ENDPOINT);
	expect(sent.hidden).toBe(true);
	expect(sent.isConnected).toBe(true);
	expect(Object.fromEntries(new FormData(sent))).toEqual({
		id_token_hint: token,
		client_id: 'wirevault',
	});
});

test('the endpoint query is posted as form fields, not lost', () => {
	const token = 'x'.repeat(20_000);
	postEndSession({
		endpoint: `${ENDPOINT}?tenant=acme&client_id=old`,
		params: { id_token_hint: token, client_id: 'wirevault' },
	});
	const sent = submit.mock.contexts[0] as HTMLFormElement;
	expect(sent.action).toBe(ENDPOINT);
	expect(Object.fromEntries(new FormData(sent))).toEqual({
		tenant: 'acme',
		id_token_hint: token,
		client_id: 'wirevault',
	});
});
