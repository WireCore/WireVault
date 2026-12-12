import { afterEach, expect, test, vi } from 'vitest';
import { postEndSession } from './endSession';

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

test('posts the ID token as a hidden form, also one over 16 KB that no GET address carries', () => {
	const submit = vi
		.spyOn(HTMLFormElement.prototype, 'submit')
		.mockImplementation(() => {});
	const token = 'x'.repeat(20_000);
	postEndSession({
		endpoint: 'https://cloud.example/api/auth/oauth2/end-session',
		params: { id_token_hint: token, client_id: 'wirevault' },
	});
	const sent = submit.mock.contexts[0] as HTMLFormElement;
	expect(submit).toHaveBeenCalledOnce();
	expect(sent.method).toBe('post');
	expect(sent.action).toBe(
		'https://cloud.example/api/auth/oauth2/end-session'
	);
	expect(sent.hidden).toBe(true);
	expect(sent.isConnected).toBe(true);
	expect(Object.fromEntries(new FormData(sent))).toEqual({
		id_token_hint: token,
		client_id: 'wirevault',
	});
});
