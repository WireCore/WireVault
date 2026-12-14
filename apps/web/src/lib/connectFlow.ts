import { ref } from 'vue';
import { useRoute } from 'vue-router';
import { errorCode } from '@wirevault/client/lib/errors';
import { useErrorText } from '@wirevault/ui/errorText';

export const one = (value: unknown) => (typeof value === 'string' ? value : '');

export const validPort = (port: string) =>
	/^[1-9]\d{3,4}$/.test(port) &&
	Number(port) >= 1024 &&
	Number(port) <= 65535;

export const loopbackUrl = (port: string, code: string, state: string) => {
	const url = new URL('http://127.0.0.1:' + port + '/callback');
	url.searchParams.set('code', code);
	url.searchParams.set('state', state);
	return url.href;
};

/// The shared part of the pages a client app opens: the `state` and PKCE
/// `challenge` from the query, and the click that asks for a one-time code
/// (`request`) and hands it to `deliver`. `valid` is false for a bad pair.
export function useConnectFlow(
	request: (challenge: string) => Promise<string>,
	deliver: (code: string, state: string) => void
) {
	const errorText = useErrorText();
	const query = useRoute().query;
	const state = one(query.state);
	const challenge = one(query.challenge);
	const valid =
		/^[A-Za-z0-9_-]{22,64}$/.test(state) &&
		/^[A-Za-z0-9_-]{43}$/.test(challenge);

	const error = ref('');
	const busy = ref(false);
	const done = ref(false);
	// Set on 403 A-RA: connects again after the fresh sign-in.
	const reauth = ref(false);

	async function connect(retry = false) {
		error.value = '';
		reauth.value = false;
		busy.value = true;
		try {
			deliver(await request(challenge), state);
			done.value = true;
		} catch (e) {
			if (errorCode(e) === 'A-RA' && !retry) reauth.value = true;
			else error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}

	return { query, state, valid, error, busy, done, reauth, connect };
}
