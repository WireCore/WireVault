// Test relying party for the passkey spike: in-memory, one user, localhost only.
/* eslint-disable security/detect-non-literal-fs-filename -- fixed paths of a test server */
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
	generateAuthenticationOptions,
	generateRegistrationOptions,
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
	type WebAuthnCredential,
} from '@simplewebauthn/server';

const ORIGIN = 'http://localhost:5174';
const RP_ID = 'localhost';

const page = readFileSync(new URL('./index.html', import.meta.url));
const bundle = readFileSync(
	// The package's exports map hides the browser bundle, so go via the ESM entry.
	join(
		dirname(
			createRequire(import.meta.url).resolve('@simplewebauthn/browser')
		),
		'../dist/bundle/index.umd.min.js'
	)
);

let credential: WebAuthnCredential | undefined;
let challenge = '';

const readJson = async (req: IncomingMessage): Promise<unknown> => {
	const chunks: Buffer[] = [];
	for await (const c of req) chunks.push(c as Buffer);
	return JSON.parse(Buffer.concat(chunks).toString() || '{}');
};

const send = (res: ServerResponse, body: unknown, type = 'application/json') =>
	res
		.writeHead(200, { 'content-type': type })
		.end(
			typeof body === 'string' || Buffer.isBuffer(body)
				? body
				: JSON.stringify(body)
		);

createServer((req, res) => {
	void (async () => {
		try {
			if (req.method === 'GET' && req.url === '/') {
				return send(res, page, 'text/html');
			}
			if (req.method === 'GET' && req.url === '/simplewebauthn.js') {
				return send(res, bundle, 'text/javascript');
			}
			if (req.method !== 'POST') return res.writeHead(404).end();
			const body = (await readJson(req)) as never;
			switch (req.url) {
				case '/register/options': {
					const options = await generateRegistrationOptions({
						rpName: 'WireVault test RP',
						rpID: RP_ID,
						userName: 'alice',
						attestationType: 'none',
						authenticatorSelection: {
							residentKey: 'preferred',
							userVerification: 'required',
						},
					});
					challenge = options.challenge;
					return send(res, options);
				}
				case '/register/verify': {
					const v = await verifyRegistrationResponse({
						response: body,
						expectedChallenge: challenge,
						expectedOrigin: ORIGIN,
						expectedRPID: RP_ID,
						requireUserVerification: true,
					});
					if (v.verified) credential = v.registrationInfo.credential;
					return send(res, { verified: v.verified });
				}
				case '/login/options': {
					const options = await generateAuthenticationOptions({
						rpID: RP_ID,
						userVerification: 'required',
					});
					challenge = options.challenge;
					return send(res, options);
				}
				case '/login/verify': {
					if (!credential) return send(res, { verified: false });
					const v = await verifyAuthenticationResponse({
						response: body,
						expectedChallenge: challenge,
						expectedOrigin: ORIGIN,
						expectedRPID: RP_ID,
						credential,
						requireUserVerification: true,
					});
					if (v.verified)
						credential.counter = v.authenticationInfo.newCounter;
					return send(res, {
						verified: v.verified,
						newCounter: v.authenticationInfo.newCounter,
					});
				}
				default:
					return res.writeHead(404).end();
			}
		} catch (e) {
			res.writeHead(400, { 'content-type': 'application/json' }).end(
				JSON.stringify({ verified: false, error: String(e) })
			);
		}
	})();
}).listen(5174, 'localhost');
