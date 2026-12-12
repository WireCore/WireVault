import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { SignJWT, compactVerify, createLocalJWKSet } from 'jose';
import { jwksOf, makeKey, signAdminToken } from './wirecloud';

/// A WireCloud without a user interface, for the integration tests (in
/// process) and the E2E tests (own process, see the end of this file). It
/// publishes what WireCloud's `oauthProvider` publishes under `/api/auth`
/// (discovery, `/oauth2/authorize`, `/oauth2/token`, `/jwks`,
/// `/oauth2/userinfo`, `/oauth2/end-session`) and the tool JWKS under
/// `/.well-known/jwks.json`.
/// `authorize` signs in the account set by `setNext` (or `POST /test/next`)
/// at once. Like WireCloud for a client of a tool instance it needs no
/// `nonce` (CAC-ANBINDUNG 13.10).

export type FakeAccount = {
	sub: string;
	email: string;
	name: string;
	/// The `wc` claim; `undefined` leaves it out.
	wc: unknown;
	/// `wc` only in the userinfo answer, not in the ID token.
	wcInUserInfoOnly?: boolean;
	/// `iat` of the ID token in seconds; default now.
	iat?: number;
	/// No `sid` in the ID token, as WireCloud for a client without
	/// `enableEndSession`.
	withoutSid?: boolean;
};

export type AdminTokenOptions = {
	audience?: string;
	typ?: string;
	issuedAt?: number;
	expiresAt?: number;
};

export type FakeWireCloud = {
	/// Where WireCloud is (`WIRECLOUD_URL`, also the admin token issuer).
	url: string;
	/// `WIRECLOUD_OIDC_ISSUER`.
	oidcIssuer: string;
	setNext(account: FakeAccount): void;
	adminToken(scopes: string[], opts?: AdminTokenOptions): Promise<string>;
	stop(): Promise<void>;
};

export type FakeOptions = {
	port?: number;
	host?: string;
	/// The address to publish; default `http://127.0.0.1:<port>`.
	publicUrl?: string;
	clientId?: string;
	clientSecret?: string;
	/// `aud` of the admin tokens (the instance's `WIRECLOUD_AUDIENCE`).
	audience?: string;
};

type Grant = {
	account: FakeAccount;
	redirectUri: string;
	challenge: string;
	scopes: string[];
};

const now = () => Math.floor(Date.now() / 1000);
const s256 = (verifier: string) =>
	createHash('sha256').update(verifier).digest('base64url');

async function body(request: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString('utf8');
}

export async function start(options: FakeOptions = {}): Promise<FakeWireCloud> {
	const clientId = options.clientId ?? 'wirevault';
	const clientSecret = options.clientSecret ?? 'client-secret';
	const audience = options.audience ?? 'https://vault.example.com';
	const oidcKey = await makeKey('oidc-1');
	const adminKey = await makeKey('admin-1');
	let next: FakeAccount | null = null;
	const codes = new Map<string, Grant>();
	const accessTokens = new Map<string, Grant>();
	// Filled in once the port is known.
	let url = '';
	let issuer = '';

	const claims = (grant: Grant, idToken = false) => ({
		...(grant.scopes.includes('email')
			? { email: grant.account.email, email_verified: true }
			: {}),
		...(grant.scopes.includes('profile')
			? { name: grant.account.name }
			: {}),
		...(grant.account.wc === undefined ||
		(idToken && grant.account.wcInUserInfoOnly)
			? {}
			: { wc: grant.account.wc }),
	});

	const handle = async (
		request: IncomingMessage,
		response: ServerResponse
	) => {
		const send = (status: number, json: unknown) => {
			response.writeHead(status, { 'content-type': 'application/json' });
			response.end(JSON.stringify(json));
		};
		const at = new URL(request.url ?? '/', url);
		const route = `${request.method} ${at.pathname}`;
		try {
			if (route === 'GET /api/auth/.well-known/openid-configuration') {
				return send(200, {
					issuer,
					authorization_endpoint: `${issuer}/oauth2/authorize`,
					token_endpoint: `${issuer}/oauth2/token`,
					jwks_uri: `${issuer}/jwks`,
					userinfo_endpoint: `${issuer}/oauth2/userinfo`,
					end_session_endpoint: `${issuer}/oauth2/end-session`,
					scopes_supported: ['openid', 'email', 'profile'],
					response_types_supported: ['code'],
					response_modes_supported: ['query'],
					grant_types_supported: ['authorization_code'],
					token_endpoint_auth_methods_supported: [
						'client_secret_basic',
						'client_secret_post',
					],
					code_challenge_methods_supported: ['S256'],
					authorization_response_iss_parameter_supported: true,
					subject_types_supported: ['public'],
					id_token_signing_alg_values_supported: ['EdDSA'],
				});
			}
			if (route === 'GET /api/auth/jwks') {
				return send(200, jwksOf(oidcKey));
			}
			if (route === 'GET /.well-known/jwks.json') {
				return send(200, jwksOf(adminKey));
			}
			if (route === 'GET /api/auth/oauth2/authorize') {
				const query = at.searchParams;
				const redirectUri = query.get('redirect_uri');
				const state = query.get('state');
				const challenge = query.get('code_challenge');
				if (
					query.get('client_id') !== clientId ||
					!redirectUri ||
					query.get('response_type') !== 'code' ||
					!state ||
					!challenge ||
					query.get('code_challenge_method') !== 'S256' ||
					!next
				) {
					return send(400, { error: 'invalid_request' });
				}
				const code = randomBytes(16).toString('base64url');
				codes.set(code, {
					account: next,
					redirectUri,
					challenge,
					scopes: (query.get('scope') ?? '').split(' '),
				});
				const back = new URL(redirectUri);
				back.searchParams.set('code', code);
				back.searchParams.set('state', state);
				back.searchParams.set('iss', issuer);
				response.writeHead(302, { location: back.toString() });
				return response.end();
			}
			if (route === 'POST /api/auth/oauth2/token') {
				const form = new URLSearchParams(await body(request));
				const basic = /^Basic (.+)$/i.exec(
					request.headers.authorization ?? ''
				);
				const [id, secret] = basic
					? Buffer.from(basic[1], 'base64')
							.toString('utf8')
							.split(':')
							.map(decodeURIComponent)
					: [form.get('client_id'), form.get('client_secret')];
				if (id !== clientId || secret !== clientSecret) {
					return send(401, { error: 'invalid_client' });
				}
				const code = form.get('code') ?? '';
				const grant = codes.get(code);
				codes.delete(code);
				if (
					form.get('grant_type') !== 'authorization_code' ||
					!grant ||
					form.get('redirect_uri') !== grant.redirectUri ||
					s256(form.get('code_verifier') ?? '') !== grant.challenge
				) {
					return send(400, { error: 'invalid_grant' });
				}
				const accessToken = randomBytes(24).toString('base64url');
				accessTokens.set(accessToken, grant);
				const idToken = await new SignJWT({
					...claims(grant, true),
					...(grant.account.withoutSid ? {} : { sid: randomUUID() }),
				})
					.setProtectedHeader({
						alg: 'EdDSA',
						kid: oidcKey.kid,
						typ: 'JWT',
					})
					.setIssuer(issuer)
					.setSubject(grant.account.sub)
					.setAudience(clientId)
					.setIssuedAt(grant.account.iat ?? now())
					.setExpirationTime(now() + 300)
					.sign(oidcKey.privateKey);
				return send(200, {
					access_token: accessToken,
					token_type: 'Bearer',
					expires_in: 300,
					id_token: idToken,
					scope: grant.scopes.join(' '),
				});
			}
			if (route === 'GET /api/auth/oauth2/userinfo') {
				const token = /^Bearer (.+)$/i.exec(
					request.headers.authorization ?? ''
				)?.[1];
				const grant = token ? accessTokens.get(token) : undefined;
				if (!grant) return send(401, { error: 'invalid_token' });
				return send(200, { sub: grant.account.sub, ...claims(grant) });
			}
			// RP-initiated logout with a hint of this client (signature, `iss`,
			// `aud` and `sid`, not `exp`, as WireCloud checks it): WireCloud
			// ends its session and, without a registered
			// `post_logout_redirect_uri`, shows that it did. As there, by GET
			// or a form POST; Node's 16 KiB header limit holds for both.
			if (
				route === 'GET /api/auth/oauth2/end-session' ||
				route === 'POST /api/auth/oauth2/end-session'
			) {
				const form =
					request.method === 'POST'
						? new URLSearchParams(await body(request))
						: at.searchParams;
				const hint = form.get('id_token_hint') ?? '';
				const verified = await compactVerify(
					hint,
					createLocalJWKSet(jwksOf(oidcKey))
				).catch(() => undefined);
				const payload = verified
					? (JSON.parse(
							new TextDecoder().decode(verified.payload)
						) as {
							iss?: unknown;
							aud?: unknown;
							sid?: unknown;
						})
					: {};
				if (
					form.get('client_id') !== clientId ||
					payload.iss !== issuer ||
					payload.aud !== clientId ||
					typeof payload.sid !== 'string'
				) {
					return send(400, { error: 'invalid_request' });
				}
				response.writeHead(200, { 'content-type': 'text/html' });
				return response.end('<p>Signed out of WireCloud.</p>');
			}
			// Test control, for the E2E tests in their own process.
			if (route === 'POST /test/next') {
				next = JSON.parse(await body(request)) as FakeAccount;
				return send(200, { ok: true });
			}
			if (route === 'POST /test/admin-token') {
				const { scopes, ...opts } = JSON.parse(await body(request)) as {
					scopes: string[];
				} & AdminTokenOptions;
				return send(200, { token: await adminToken(scopes, opts) });
			}
			return send(404, { error: 'not_found' });
		} catch (error) {
			return send(500, { error: String(error) });
		}
	};
	const server = createServer((request, response) => {
		void handle(request, response);
	});

	const adminToken = (scopes: string[], opts: AdminTokenOptions = {}) =>
		signAdminToken({
			key: adminKey,
			typ: opts.typ,
			scope: scopes.join(' '),
			issuer: url,
			audience: opts.audience ?? audience,
			issuedAt: opts.issuedAt ?? now(),
			expiresAt: opts.expiresAt ?? now() + 300,
			jti: randomUUID(),
		});

	await new Promise<void>((resolve) =>
		server.listen(options.port ?? 0, options.host ?? '127.0.0.1', resolve)
	);
	const { port } = server.address() as AddressInfo;
	url = (options.publicUrl ?? `http://127.0.0.1:${port}`).replace(/\/+$/, '');
	issuer = `${url}/api/auth`;

	return {
		url,
		oidcIssuer: issuer,
		setNext: (account) => {
			next = account;
		},
		adminToken,
		stop: () =>
			new Promise<void>((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve()))
			),
	};
}

// Own process (E2E): `npx tsx test/helpers/fakeWireCloud.ts`.
if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const port = Number(process.env.FAKE_WIRECLOUD_PORT) || 8090;
	const fake = await start({
		port,
		host: '0.0.0.0',
		publicUrl: process.env.FAKE_WIRECLOUD_URL,
		clientId: process.env.WIRECLOUD_OIDC_CLIENT_ID,
		clientSecret: process.env.WIRECLOUD_OIDC_CLIENT_SECRET,
		audience: process.env.WIRECLOUD_AUDIENCE ?? process.env.PUBLIC_URL,
	});
	process.stdout.write(`fake WireCloud at ${fake.url} (port ${port})\n`);
}
