import { toB64url, toCredential } from '@@/utils/webauthn';

// The page's world: answers `navigator.credentials.create/get` for public
// keys through the relay (passkey-relay.content.ts) and the background, or
// passes the call on to the browser unchanged. The page controls this world
// entirely, so nothing here is trusted: it only shapes the request and the
// answer. Registered at runtime with `<all_urls>` (entrypoints/background.ts),
// at document_start, before the page's scripts.
export default defineContentScript({
	registration: 'runtime',
	world: 'MAIN',
	main() {
		const creds = navigator.credentials;
		if (!creds) return;
		const origCreate = creds.create.bind(creds);
		const origGet = creds.get.bind(creds);
		let next = 0;

		// isView and ArrayBuffer's own byteLength getter, not instanceof: an
		// ArrayBuffer from another frame is of another realm. Anything else
		// (an array, a number, a look-alike) throws, and the browser answers
		// with its TypeError. Taken before the page's scripts can replace it.
		// eslint-disable-next-line @typescript-eslint/unbound-method -- called with .call(b)
		const byteLength = Object.getOwnPropertyDescriptor(
			ArrayBuffer.prototype,
			'byteLength'
		)!.get!;
		const bytes = (b: BufferSource) =>
			toB64url(
				ArrayBuffer.isView(b)
					? new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
					: new Uint8Array(b, 0, byteLength.call(b) as number)
			);
		// The page's timeout in ms, else 5 minutes (setTimeout's maximum at
		// most).
		const limit = (timeout: unknown) => {
			const ms = Number(timeout);
			return ms > 0 ? Math.min(ms, 2 ** 31 - 1) : 5 * 60_000;
		};

		// The relay's answer for `request`; an abort rejects with the
		// signal's reason, the timeout with NotAllowedError (as the
		// browser does), and both close the question.
		const ask = (
			request: object,
			signal: AbortSignal | null | undefined,
			timeout: number
		) =>
			new Promise<unknown>((resolve, reject) => {
				const id = next++;
				const post = (data: object) =>
					window.postMessage(
						{ source: 'wirevault-passkey', id, ...data },
						'/'
					);
				const done = () => {
					clearTimeout(timer);
					window.removeEventListener('message', onReply);
					signal?.removeEventListener('abort', onAbort);
				};
				const stop = (reason: Error) => {
					done();
					post({ abort: true });
					reject(reason);
				};
				const onReply = (ev: MessageEvent) => {
					const d = ev.data as
						| { source?: string; id?: number; response?: unknown }
						| undefined;
					if (
						ev.source !== window ||
						d?.source !== 'wirevault-passkey-reply' ||
						d.id !== id
					)
						return;
					done();
					resolve(d.response);
				};
				// As the browser does: the signal's reason, whatever it is.
				const onAbort = () => stop(signal!.reason as Error);
				const timer = setTimeout(
					() =>
						stop(
							new DOMException(
								'The operation either timed out or was not allowed.',
								'NotAllowedError'
							)
						),
					timeout
				);
				window.addEventListener('message', onReply);
				signal?.addEventListener('abort', onAbort);
				post({ request });
			});

		// The page's options, or null for the browser (other credential
		// types, conditional mediation, values that do not encode).
		async function answer(
			kind: 'create' | 'get',
			options:
				| CredentialCreationOptions
				| CredentialRequestOptions
				| undefined,
			extensions: Record<string, unknown>
		) {
			const signal = options?.signal;
			if (signal?.aborted) throw signal.reason;
			let request: object;
			let timeout: number;
			try {
				if (kind === 'create') {
					const pk = (options as CredentialCreationOptions)
						.publicKey!;
					timeout = limit(pk.timeout);
					request = {
						type: 'create',
						rpId: pk.rp.id ?? null,
						challenge: bytes(pk.challenge),
						user: {
							id: bytes(pk.user.id),
							name: pk.user.name,
							displayName: pk.user.displayName,
						},
						algs: pk.pubKeyCredParams
							.filter((p) => p.type === 'public-key')
							.map((p) => p.alg),
						exclude: (pk.excludeCredentials ?? []).map((c) =>
							bytes(c.id)
						),
					};
				} else {
					const pk = (options as CredentialRequestOptions).publicKey!;
					timeout = limit(pk.timeout);
					request = {
						type: 'get',
						rpId: pk.rpId ?? null,
						challenge: bytes(pk.challenge),
						allow: (pk.allowCredentials ?? []).map((c) =>
							bytes(c.id)
						),
					};
				}
			} catch {
				return null;
			}
			const result = toCredential(
				await ask(request, signal, timeout),
				extensions
			);
			if (result instanceof DOMException) throw result;
			return result;
		}

		creds.create = async (options?: CredentialCreationOptions) => {
			const pk = options?.publicKey;
			if (
				!pk ||
				(options as { mediation?: string }).mediation === 'conditional'
			)
				return origCreate(options);
			const extensions = pk.extensions?.credProps
				? { credProps: { rk: true } }
				: {};
			return (
				(await answer('create', options, extensions)) ??
				origCreate(options)
			);
		};

		creds.get = async (options?: CredentialRequestOptions) => {
			if (!options?.publicKey || options.mediation === 'conditional')
				return origGet(options);
			return (await answer('get', options, {})) ?? origGet(options);
		};
	},
});
