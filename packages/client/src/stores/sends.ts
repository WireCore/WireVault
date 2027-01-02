import { defineStore } from 'pinia';
import { ref } from 'vue';
import { v4 } from 'uuid';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { translate } from '../i18n';
import { openStream, sealStream, sealedSize } from '../lib/attachmentApi';
import { safeMime } from '../lib/fileName';
import * as api from '../lib/sendApi';
import { toB64 } from '../lib/vaultApi';
import { useItemsStore } from './items';
import { useVaultStore } from './vault';

/// What a new Send holds and how long it lives.
export type NewSend = {
	title: string;
	text?: string;
	file?: File;
	expiresAt: Date;
	maxViews?: number;
	password?: string;
	hideSender: boolean;
};

/// A submission's text goes into the note while it fits an item easily
/// (fields take 65 536 characters); a longer one becomes an attachment.
const NOTE_MAX_BYTES = 60_000;
const TEXT_FILE = 'text.txt';
const utf8 = new TextEncoder();

/// What one intake did: the submissions taken in, and those that failed
/// (they stay on the server until taken in or discarded).
export type Intake = {
	taken: number;
	failed: { id: string; createdAt: string; error: unknown }[];
};

/// A waiting submission opened for the owner before it is taken in: its
/// text, or the name of its file (`submissionFile` loads that); `error` when
/// it does not open.
export type Waiting = {
	submission: api.SubmissionDto;
	text?: string;
	fileName?: string;
	error?: unknown;
};

/// The owner's own view of a Send (`title`) or request (`label`).
export type OwnerMeta = { title?: string; label?: string };

/// The own Sends and Reverse Send requests. A Send's link key is never
/// stored, so its link is shown once, right after it was made; title and
/// label are kept for the owner sealed under the user data key
/// (`ownerMeta`), as is a request's private key, so a rotation of the
/// target vault's key does not touch it.
export const useSendsStore = defineStore('sends', () => {
	const sends = ref<api.SendDto[]>([]);
	const requests = ref<api.SendRequestDto[]>([]);
	// Opened `ownerMeta` by Send or request id; one that does not open is
	// missing.
	const owned = ref(new Map<string, OwnerMeta>());
	// Bumped by `clear()`: a load that started before the lock keeps nothing.
	let epoch = 0;
	const proven = <T>(action: () => Promise<T>) =>
		useVaultStore().withProof(action);
	const release = (handle: number) =>
		void crypto.releaseKey(handle).catch(() => {});
	const dataKey = () => useItemsStore().userDataKey();

	const sealOwnerMeta = async (id: string, meta: OwnerMeta) =>
		crypto.sealSendOwnerMeta(
			dataKey(),
			id,
			utf8.encode(JSON.stringify(meta))
		);

	async function openOwnerMeta(
		rows: { id: string; ownerMeta: string | null }[]
	) {
		const next = new Map<string, OwnerMeta>();
		await Promise.all(
			rows.map(async (r) => {
				if (!r.ownerMeta) return;
				try {
					const value = JSON.parse(
						api.joinText([
							await crypto.openSendOwnerMeta(
								dataKey(),
								r.ownerMeta,
								r.id
							),
						])
					) as Record<string, unknown>;
					next.set(r.id, {
						...(typeof value.title === 'string' && {
							title: value.title,
						}),
						...(typeof value.label === 'string' && {
							label: value.label,
						}),
					});
				} catch {
					// Shown without it.
				}
			})
		);
		return next;
	}

	async function load() {
		const mine = epoch;
		const [s, r] = await Promise.all([
			proven(api.listSends),
			proven(api.listRequests),
		]);
		const opened = await openOwnerMeta([...s, ...r]);
		if (mine !== epoch) return;
		owned.value = opened;
		[sends.value, requests.value] = [s, r];
	}

	/// On lock: nothing of the account stays in memory.
	function clear() {
		epoch++;
		sends.value = [];
		requests.value = [];
		owned.value = new Map();
	}

	/// Seals and uploads a Send; returns its link (with the link key).
	/// `SEND_TOO_LARGE` (with `limit`) before anything is sealed.
	async function createSend(input: NewSend, progress?: (s: number) => void) {
		const source = input.file ?? new Blob([input.text ?? '']);
		const kind: api.SendKind = input.file ? 'file' : 'text';
		const limit =
			kind === 'file' ? await api.sendLimit() : api.MAX_TEXT_BYTES;
		if (limit !== undefined && source.size > limit)
			throw Object.assign(new Error('SEND_TOO_LARGE'), { limit });
		const id = v4();
		const linkKey = await crypto.newSendLinkKey();
		const headers: Record<string, string> = {
			'x-wirevault-send-kind': kind,
			'x-wirevault-send-expires-at': input.expiresAt.toISOString(),
			'x-wirevault-send-hide-sender': String(input.hideSender),
		};
		if (input.maxViews)
			headers['x-wirevault-send-max-views'] = String(input.maxViews);
		if (input.title)
			headers['x-wirevault-send-owner-meta'] = await sealOwnerMeta(id, {
				title: input.title,
			});
		let passwordKey: number | undefined;
		let key: number;
		try {
			if (input.password) {
				const salt = globalThis.crypto.getRandomValues(
					new Uint8Array(16)
				);
				const { m, t, p } = api.SEND_KDF;
				passwordKey = await crypto.sendPasswordKey(
					input.password,
					salt,
					m,
					t,
					p
				);
				headers['x-wirevault-send-kdf-salt'] = toB64(salt);
				headers['x-wirevault-send-kdf-params'] = `${m},${t},${p}`;
				headers['x-wirevault-send-proof'] = toB64(
					await crypto.sendProof(linkKey, passwordKey)
				);
			}
			key = await crypto.sendKey(linkKey, passwordKey);
		} finally {
			if (passwordKey !== undefined) release(passwordKey);
		}
		try {
			headers['x-wirevault-send-meta'] = await api.sealMeta(
				crypto,
				key,
				id,
				{
					title: input.title,
					...(input.file && {
						name: input.file.name,
						type: input.file.type,
					}),
				}
			);
			const body = await sealStream(
				crypto,
				key,
				id,
				source.stream(),
				source.size,
				progress,
				'send'
			);
			if (body.size !== sealedSize(source.size))
				throw new Error('FILE_CHANGED');
			const send = await api.retried(() =>
				proven(() => api.putSend(id, body, headers))
			);
			if (input.title) owned.value.set(id, { title: input.title });
			sends.value = [send, ...sends.value.filter((s) => s.id !== id)];
			return api.shareLink('s', id, linkKey);
		} finally {
			release(key);
		}
	}

	async function deleteSend(id: string) {
		await proven(() => api.deleteSend(id));
		sends.value = sends.value.filter((s) => s.id !== id);
	}

	/// A request into `vaultId` (write access): its private key and optional
	/// `label` sealed under the user data key on the server, its public key
	/// only in the link.
	async function createRequest(
		vaultId: string,
		expiresAt: Date,
		maxSubmissions: number,
		label = ''
	) {
		if (!useItemsStore().vaultKey(vaultId))
			throw new Error('VAULT_NOT_FOUND');
		const id = v4();
		const pair = await crypto.newKeyPair();
		try {
			const body = {
				id,
				vaultId,
				privateKey: await crypto.sealSendRequestKey(
					dataKey(),
					pair.handle,
					id
				),
				...(label && { ownerMeta: await sealOwnerMeta(id, { label }) }),
				publicKeyHash: await api.publicKeyHash(pair.publicKey),
				expiresAt: expiresAt.toISOString(),
				maxSubmissions,
			};
			const request = await proven(() => api.createRequest(body));
			if (label) owned.value.set(id, { label });
			requests.value = [request, ...requests.value];
			return api.shareLink('r', id, pair.publicKey);
		} finally {
			release(pair.handle);
		}
	}

	async function deleteRequest(id: string) {
		await proven(() => api.deleteRequest(id));
		requests.value = requests.value.filter((r) => r.id !== id);
	}

	/// Runs `action` with the private key of `request`.
	async function withRequestKey<T>(
		request: api.SendRequestDto,
		action: (requestKey: number) => Promise<T>
	) {
		const requestKey = await crypto.openSendRequestKey(
			dataKey(),
			request.privateKey,
			request.id
		);
		try {
			return await action(requestKey);
		} finally {
			release(requestKey);
		}
	}

	/// The waiting submissions of `request`, oldest first, with their texts.
	/// Nothing is taken in or deleted; a file is only named.
	const openSubmissions = (request: api.SendRequestDto): Promise<Waiting[]> =>
		withRequestKey(request, async (requestKey) => {
			const opened: Waiting[] = [];
			const list = await proven(() => api.listSubmissions(request.id));
			for (const submission of list) {
				try {
					opened.push({
						submission,
						...(await peek(request, requestKey, submission)),
					});
				} catch (error) {
					opened.push({ submission, error });
				}
			}
			return opened;
		});

	async function peek(
		request: api.SendRequestDto,
		requestKey: number,
		s: api.SubmissionDto
	) {
		const key = await crypto.unwrapSubmissionKey(
			requestKey,
			s.key,
			request.id
		);
		let meta: api.SendMeta;
		try {
			meta = await api.openMeta(crypto, key, s.meta, request.id);
		} finally {
			release(key);
		}
		if (meta.kind === 'file') return { fileName: meta.name || 'file' };
		// A text that intake makes an attachment is offered as that file.
		if (s.size > sealedSize(NOTE_MAX_BYTES)) return { fileName: TEXT_FILE };
		return { text: (await read(request, requestKey, s)).text };
	}

	/// The file of a waiting submission.
	const submissionFile = (
		request: api.SendRequestDto,
		submission: api.SubmissionDto
	) =>
		withRequestKey(
			request,
			async (requestKey) =>
				(await read(request, requestKey, submission)).file
		);

	/// Takes the waiting submissions of `request` (only `submissionId`, if
	/// given) into its vault as notes (a file as its attachment), then
	/// acknowledges them, which deletes them on the server. A submission
	/// whose note already exists (the acknowledgement failed before) is not
	/// made twice: the note in the target vault carries the submission id.
	async function intake(
		request: api.SendRequestDto,
		submissionId?: string
	): Promise<Intake> {
		// The note needs a write key of the target vault; the request key
		// does not depend on it.
		if (!useItemsStore().vaultKey(request.vaultId))
			throw new Error('VAULT_NOT_FOUND');
		let taken = 0;
		const failed: Intake['failed'] = [];
		try {
			await withRequestKey(request, async (requestKey) => {
				const list = await proven(() =>
					api.listSubmissions(request.id)
				);
				// One that fails (damaged, or too large to store) must not
				// hold up the others: it is reported and stays on the server.
				for (const s of list) {
					if (submissionId && s.id !== submissionId) continue;
					try {
						await takeOne(request, requestKey, s);
						taken++;
					} catch (error) {
						failed.push({
							id: s.id,
							createdAt: s.createdAt,
							error,
						});
					}
				}
			});
		} finally {
			dropPending(request.id, taken);
		}
		await dropFinished(request.id);
		return { taken, failed };
	}

	function dropPending(requestId: string, count: number) {
		requests.value = requests.value.map((r) =>
			r.id === requestId
				? { ...r, pending: Math.max(0, r.pending - count) }
				: r
		);
	}

	/// Deletes a request that takes no more submissions and holds none. The
	/// server is asked first: the loaded list may be older than the last
	/// submission. If it fails, the request just stays in the list.
	async function dropFinished(requestId: string) {
		try {
			const now = (await proven(api.listRequests)).find(
				(r) => r.id === requestId
			);
			if (now && !now.pending && now.submissions >= now.maxSubmissions)
				await deleteRequest(requestId);
		} catch {
			// The submissions are safe either way.
		}
	}

	/// Deletes a submission without a note.
	async function discardSubmission(requestId: string, submissionId: string) {
		await proven(() => api.ackSubmission(requestId, submissionId));
		dropPending(requestId, 1);
		await dropFinished(requestId);
	}

	/// Opens the content of a submission: its text, or its file (also a text
	/// too long for a note).
	async function read(
		request: api.SendRequestDto,
		requestKey: number,
		s: api.SubmissionDto
	): Promise<{ text: string; file?: { data: Blob; name: string } }> {
		const key = await crypto.unwrapSubmissionKey(
			requestKey,
			s.key,
			request.id
		);
		try {
			const meta = await api.openMeta(crypto, key, s.meta, request.id);
			const response = await proven(() =>
				api.getSubmission(request.id, s.id)
			);
			const parts = await openStream(
				crypto,
				key,
				request.id,
				response.body!,
				undefined,
				'send'
			);
			if (meta.kind === 'file')
				return {
					text: '',
					file: {
						data: new Blob(parts, { type: safeMime(meta.type) }),
						name: meta.name || 'file',
					},
				};
			const text = api.joinText(parts);
			if (utf8.encode(text).length <= NOTE_MAX_BYTES) return { text };
			return {
				text: '',
				file: {
					data: new Blob([text], { type: 'text/plain' }),
					name: TEXT_FILE,
				},
			};
		} finally {
			release(key);
		}
	}

	/// The name of the request, with the time where several submissions may
	/// share it; without a name the file's, or "Submission" and the time.
	function noteTitle(
		request: api.SendRequestDto,
		s: api.SubmissionDto,
		fileName?: string
	) {
		const time = new Date(s.createdAt).toLocaleString();
		const label = owned.value.get(request.id)?.label;
		if (label)
			return request.maxSubmissions > 1 ? `${label}, ${time}` : label;
		return fileName && fileName !== TEXT_FILE
			? fileName
			: `${translate('send.intakeTitle')} ${time}`;
	}

	async function takeOne(
		request: api.SendRequestDto,
		requestKey: number,
		s: api.SubmissionDto
	) {
		const items = useItemsStore();
		const { text, file } = await read(request, requestKey, s);
		let entry = [...items.items.values()].find(
			(e) =>
				e.vaultId === request.vaultId && e.item.sendSubmission === s.id
		);
		if (!entry) {
			const draft = await items.create('note', request.vaultId);
			draft.item.title = noteTitle(request, s, file?.name);
			draft.item.sendSubmission = s.id;
			const notes = draft.item.sections
				.flatMap((section) => section.fields)
				.find((f) => f.id === 'notes');
			if (notes) notes.value = text;
			entry = await items.save(draft, draft.item);
		}
		// Waiting in the offline queue: not on the server yet.
		if (items.pending.some((e) => e.itemId === entry.id))
			throw new Error('INTAKE_PENDING');
		if (file && !items.attachments.get(entry.id)?.length)
			await items.uploadAttachment(entry.id, file.data, file.name);
		await proven(() => api.ackSubmission(request.id, s.id));
	}

	return {
		sends,
		requests,
		owned,
		load,
		clear,
		createSend,
		deleteSend,
		createRequest,
		deleteRequest,
		openSubmissions,
		submissionFile,
		intake,
		discardSubmission,
	};
});
