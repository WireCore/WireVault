import { v4 } from 'uuid';
import type { CryptoApi } from '../crypto/cryptoApi';
import { openStream, sealStream } from './attachmentApi';
import { ApiError } from './errors';
import { safeFileName } from './fileName';
import { apiFetch, apiStream, apiUrl } from './http';
import { unreachable } from './offlineCache';
import { fromB64, toB64 } from './vaultApi';

/// Send and Reverse Send (docs/CLIENT.md, Send, Reverse Send and their
/// routes). The public pages (`/s/:id`, `/r/:id`) use only this file and
/// the crypto worker: no store, no session, no cookie.

export type SendKind = 'text' | 'file';
export type KdfParams = { m: number; t: number; p: number };
export type SendDto = {
	id: string;
	kind: SendKind;
	size: number;
	meta: string;
	ownerMeta: string | null;
	password: boolean;
	expiresAt: string;
	maxViews: number | null;
	views: number;
	hideSender: boolean;
	createdAt: string;
};
export type SendRequestDto = {
	id: string;
	vaultId: string;
	privateKey: string;
	ownerMeta: string | null;
	expiresAt: string;
	maxSubmissions: number;
	submissions: number;
	pending: number;
	createdAt: string;
};
export type SubmissionDto = {
	id: string;
	size: number;
	key: string;
	meta: string;
	createdAt: string;
};
export type SendInfo = {
	kind: SendKind;
	size: number;
	password: boolean;
	kdfSalt: string | null;
	kdfParams: KdfParams | null;
	expiresAt: string;
};
export type RequestInfo = {
	publicKeyHash: string;
	expiresAt: string;
	remaining: number;
	maxFileBytes: number;
};
/// The sealed metadata (the client's JSON): a Send's title and file name; a
/// submission's kind and file name.
export type SendMeta = {
	kind?: SendKind;
	title?: string;
	name?: string;
	type?: string;
};

/// The master password's parameters for new wraps (KDF and its bounds).
export const SEND_KDF: KdfParams = { m: 65536, t: 3, p: 1 };
export const MAX_DAYS = 30;
/// Title and label: short enough that their sealed JSON fits the server's
/// 2048-character envelopes.
export const MAX_TITLE_CHARS = 200;
/// A text Send is one block.
export const MAX_TEXT_BYTES = 1024 * 1024;

const enc = encodeURIComponent;
const utf8 = new TextEncoder();

export const toB64url = (bytes: Uint8Array) =>
	toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64url = (text: string) =>
	fromB64(text.replace(/-/g, '+').replace(/_/g, '/'));

/// The 32-byte key of the page's fragment (`#<b64url>`), or null. The
/// fragment leaves the address bar and this tab's history entry at once,
/// before anything else runs; the key lives in memory only. The browser's
/// global history (and its sync, a session restore) may already hold the
/// full URL: that is out of the page's reach.
export function takeFragmentKey(): Uint8Array | null {
	const hash = location.hash.slice(1);
	history.replaceState(
		history.state,
		'',
		location.pathname + location.search
	);
	try {
		const key = fromB64url(hash);
		return key.length === 32 ? key : null;
	} catch {
		return null;
	}
}

/// `/s/<id>#<key>` or `/r/<id>#<public key>` at the server's origin (the
/// desktop app's server, the page's own in the web app).
export const shareLink = (kind: 's' | 'r', id: string, key: Uint8Array) =>
	`${new URL(apiUrl(`/${kind}/${id}`), location.href).href}#${toB64url(key)}`;

export const publicKeyHash = async (publicKey: Uint8Array) =>
	toB64(
		new Uint8Array(
			await crypto.subtle.digest('SHA-256', publicKey as BufferSource)
		)
	);

const RETRIES = 3;
/// A lost answer or connection is tried again as it is: the server answers
/// the same upload under the same id with 200.
export async function retried<T>(send: () => Promise<T>): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await send();
		} catch (error) {
			if (!unreachable(error) || attempt >= RETRIES) throw error;
			await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
		}
	}
}

/// The UTF-8 text of opened blocks (a character may span two blocks).
export function joinText(parts: Uint8Array[]) {
	const decoder = new TextDecoder();
	return (
		parts.map((p) => decoder.decode(p, { stream: true })).join('') +
		decoder.decode()
	);
}

export const sealMeta = async (
	crypto: CryptoApi,
	key: number,
	id: string,
	meta: SendMeta
) => crypto.sealSendMeta(key, id, utf8.encode(JSON.stringify(meta)));

export async function openMeta(
	crypto: CryptoApi,
	key: number,
	envelope: string,
	id: string
): Promise<SendMeta> {
	const value: unknown = JSON.parse(
		new TextDecoder().decode(await crypto.openSendMeta(key, envelope, id))
	);
	const m = (value ?? {}) as Record<string, unknown>;
	const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
	return {
		kind: m.kind === 'file' || m.kind === 'text' ? m.kind : undefined,
		title: text(m.title),
		// The submitter or sender chose it: shown and saved as a file name.
		name: typeof m.name === 'string' ? safeFileName(m.name) : undefined,
		type: text(m.type),
	};
}

// ---- Signed in (the caller wraps them in the vault's key proof).

export async function putSend(id: string, body: Blob, headers: object) {
	const response = await apiStream(`/api/v1/sends/${enc(id)}`, {
		method: 'PUT',
		headers: {
			'content-type': 'application/octet-stream',
			...(headers as Record<string, string>),
		},
		body,
	});
	return (await response.json()) as SendDto;
}
export const listSends = () => apiFetch<SendDto[]>('/api/v1/sends');
export const deleteSend = (id: string) =>
	apiFetch<void>(`/api/v1/sends/${enc(id)}`, { method: 'DELETE' });
/// The plaintext limit of a Send file on this server.
export const sendLimit = async () =>
	(await apiFetch<{ sendMaxFileBytes?: number }>('/api/v1/instance'))
		.sendMaxFileBytes;

export const createRequest = (body: {
	id: string;
	vaultId: string;
	privateKey: string;
	ownerMeta?: string;
	publicKeyHash: string;
	expiresAt: string;
	maxSubmissions: number;
}) =>
	apiFetch<SendRequestDto>('/api/v1/send-requests', {
		method: 'POST',
		body,
	});
export const listRequests = () =>
	apiFetch<SendRequestDto[]>('/api/v1/send-requests');
export const deleteRequest = (id: string) =>
	apiFetch<void>(`/api/v1/send-requests/${enc(id)}`, { method: 'DELETE' });
export const listSubmissions = (id: string) =>
	apiFetch<SubmissionDto[]>(`/api/v1/send-requests/${enc(id)}/submissions`);
export const getSubmission = (id: string, submissionId: string) =>
	apiStream(
		`/api/v1/send-requests/${enc(id)}/submissions/${enc(submissionId)}`
	);
/// Only once the vault item exists: the server deletes the submission.
export const ackSubmission = (id: string, submissionId: string) =>
	apiFetch<void>(
		`/api/v1/send-requests/${enc(id)}/submissions/${enc(submissionId)}`,
		{ method: 'DELETE' }
	);

// ---- Public (no session): same origin, no cookie, no referrer.

async function publicCall(path: string, init: RequestInit = {}) {
	const response = await fetch(path, {
		...init,
		credentials: 'omit',
		referrerPolicy: 'no-referrer',
		cache: 'no-store',
	});
	if (!response.ok) {
		const reply = (await response.json().catch(() => null)) as {
			code?: string;
		} | null;
		throw new ApiError(reply?.code, response.status, reply);
	}
	return response;
}

export const sendInfo = async (id: string) =>
	(await (
		await publicCall(`/api/v1/public/send/${enc(id)}/info`)
	).json()) as SendInfo;

export const requestInfo = async (id: string) =>
	(await (
		await publicCall(`/api/v1/public/request/${enc(id)}/info`)
	).json()) as RequestInfo;

/// Counts a view: only after the reader asked to open it.
export async function openSend(id: string, proof?: string) {
	const response = await publicCall(`/api/v1/public/send/${enc(id)}/open`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(proof ? { proof } : {}),
	});
	return (await response.json()) as {
		kind: SendKind;
		size: number;
		meta: string;
		sender: string | null;
		token: string;
	};
}

/// Opens a Send with the fragment's link key (and the password, if it has
/// one): the proof first, then `open` (one view), then the one-time
/// download. The plaintext comes back only after the block reader's
/// `finish`. A wrong password is the server's SN-GONE, and no view.
export async function openPublicSend(
	crypto: CryptoApi,
	id: string,
	linkKey: Uint8Array,
	info: SendInfo,
	password: string,
	progress?: (bytes: number) => void
) {
	let passwordKey: number | undefined;
	try {
		let proof: string | undefined;
		if (info.password) {
			if (!info.kdfSalt || !info.kdfParams)
				throw new ApiError('SN-GONE', 404);
			const { m, t, p } = info.kdfParams;
			// The core refuses parameters outside the bounds before Argon2.
			passwordKey = await crypto.sendPasswordKey(
				password,
				fromB64(info.kdfSalt),
				m,
				t,
				p
			);
			proof = toB64(await crypto.sendProof(linkKey, passwordKey));
		}
		const opened = await openSend(id, proof);
		const key = await crypto.sendKey(linkKey, passwordKey);
		try {
			const meta = await openMeta(crypto, key, opened.meta, id);
			const content = await publicCall(
				`/api/v1/public/send/${enc(id)}/content?token=${enc(opened.token)}`
			);
			const parts = await openStream(
				crypto,
				key,
				id,
				content.body!,
				progress,
				'send'
			);
			return { kind: opened.kind, sender: opened.sender, meta, parts };
		} finally {
			void crypto.releaseKey(key).catch(() => {});
		}
	} finally {
		if (passwordKey !== undefined)
			void crypto.releaseKey(passwordKey).catch(() => {});
	}
}

/// Seals `source` for request `id` under a fresh content key wrapped to the
/// fragment's public key and uploads it with its exact length.
export async function submitToRequest(
	crypto: CryptoApi,
	id: string,
	publicKey: Uint8Array,
	source: Blob,
	meta: SendMeta,
	progress?: (share: number) => void
) {
	const submissionId = v4();
	const key = await crypto.newSymmetricKey();
	try {
		const headers = {
			'content-type': 'application/octet-stream',
			'x-wirevault-submission-key': await crypto.wrapSubmissionKey(
				key,
				publicKey,
				id
			),
			'x-wirevault-submission-meta': await sealMeta(
				crypto,
				key,
				id,
				meta
			),
		};
		const body = await sealStream(
			crypto,
			key,
			id,
			source.stream(),
			source.size,
			progress,
			'send'
		);
		await retried(() =>
			publicCall(
				`/api/v1/public/request/${enc(id)}/submissions/${submissionId}`,
				{ method: 'PUT', headers, body }
			)
		);
	} finally {
		void crypto.releaseKey(key).catch(() => {});
	}
}
