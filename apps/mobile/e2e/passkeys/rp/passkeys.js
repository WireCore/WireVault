/* global document, location, history, URLSearchParams, localStorage, navigator, crypto, btoa, atob, TextEncoder, TextDecoder -- a page in Chrome */
// A relying party in the page (mobile E2E, run.sh phase 10): registers a
// passkey (ES256, attestation none), keeps its public key in localStorage
// and checks a sign-in's client data, authenticator data and signature
// with WebCrypto. The rpId is the page's host (localhost: a secure context),
// or `?rp=` for a call with another one; `?exclude` lists the kept passkey
// as excluded on registering.
const status = document.getElementById('status');
const params = new URLSearchParams(location.search);
const rpId = params.get('rp') ?? location.hostname;
const KEY = 'wirevault-e2e-passkey';

const b64url = (bytes) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '');
const fromB64url = (text) =>
	Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
		c.charCodeAt(0)
	);
const sha256 = async (data) =>
	new Uint8Array(await crypto.subtle.digest('SHA-256', data));
const same = (a, b) =>
	// eslint-disable-next-line security/detect-object-injection -- i is the index
	a.length === b.length && a.every((x, i) => x === b[i]);

// The client data of `type` for `challenge` and this page.
function clientData(response, type, challenge) {
	const data = JSON.parse(new TextDecoder().decode(response.clientDataJSON));
	if (
		data.type !== type ||
		data.challenge !== b64url(challenge) ||
		data.origin !== location.origin
	)
		throw new Error(`client data ${JSON.stringify(data)}`);
}

// rpId hash and the flags UP and UV.
async function authenticatorData(bytes) {
	const data = new Uint8Array(bytes);
	if (!same(data.slice(0, 32), await sha256(new TextEncoder().encode(rpId))))
		throw new Error('rpId hash');
	if ((data[32] & 0x05) !== 0x05) throw new Error(`flags ${data[32]}`);
	return data;
}

// DER SEQUENCE { r, s } to WebCrypto's r || s.
function rawSignature(der) {
	const out = new Uint8Array(64);
	let at = 2;
	for (const half of [0, 32]) {
		const length = der[at + 1];
		let value = der.slice(at + 2, at + 2 + length);
		while (value.length > 32 && value[0] === 0) value = value.slice(1);
		out.set(value, half + 32 - value.length);
		at += 2 + length;
	}
	return out;
}

async function register() {
	const challenge = crypto.getRandomValues(new Uint8Array(32));
	const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null');
	const exclude =
		params.has('exclude') && kept
			? [{ type: 'public-key', id: fromB64url(kept.id) }]
			: [];
	const credential = await navigator.credentials.create({
		publicKey: {
			rp: { id: rpId, name: 'WireVault test page' },
			user: {
				id: crypto.getRandomValues(new Uint8Array(16)),
				name: `jona@${rpId}`,
				displayName: 'Jona',
			},
			challenge,
			pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
			authenticatorSelection: {
				residentKey: 'required',
				userVerification: 'required',
			},
			attestation: 'none',
			excludeCredentials: exclude,
		},
	});
	clientData(credential.response, 'webauthn.create', challenge);
	await authenticatorData(credential.response.getAuthenticatorData());
	localStorage.setItem(
		KEY,
		JSON.stringify({
			id: credential.id,
			publicKey: b64url(credential.response.getPublicKey()),
		})
	);
	return 'registered';
}

async function login() {
	const challenge = crypto.getRandomValues(new Uint8Array(32));
	const credential = await navigator.credentials.get({
		publicKey: { challenge, rpId, userVerification: 'required' },
	});
	const stored = JSON.parse(localStorage.getItem(KEY) ?? 'null');
	if (credential.id !== stored?.id) throw new Error('another credential');
	clientData(credential.response, 'webauthn.get', challenge);
	const data = await authenticatorData(credential.response.authenticatorData);
	const key = await crypto.subtle.importKey(
		'spki',
		fromB64url(stored.publicKey),
		{ name: 'ECDSA', namedCurve: 'P-256' },
		false,
		['verify']
	);
	const signed = new Uint8Array([
		...data,
		...(await sha256(credential.response.clientDataJSON)),
	]);
	const valid = await crypto.subtle.verify(
		{ name: 'ECDSA', hash: 'SHA-256' },
		key,
		rawSignature(new Uint8Array(credential.response.signature)),
		signed
	);
	if (!valid) throw new Error('signature');
	return 'signed in';
}

// The status also goes into the address (`?status=`): the address bar is
// always in the accessibility tree, the page at times not (Maestro).
function show(text, code) {
	status.textContent = text;
	params.set('status', code);
	history.replaceState(null, '', `?${params}`);
}

for (const [id, run] of [
	['register', register],
	['login', login],
]) {
	document.getElementById(id).addEventListener('click', () => {
		show('busy', 'busy');
		run().then(
			(text) => show(text, text.replace(' ', '-')),
			(e) => show(`error: ${e.name}: ${e.message}`, `error-${e.name}`)
		);
	});
}
