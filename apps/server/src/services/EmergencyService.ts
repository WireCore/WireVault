import prisma from 'database';
import { PUBLIC_URL, SMTP_HOST } from 'globals';
import { toLocale } from 'lib/locale';
import { type EmergencyMailKind, sendEmergencyMail } from 'lib/mails';
import { authRequest, record } from 'services/AuditService';
import { consumeChallenge, createChallenge } from 'services/KeyProofService';
import {
	assertKdfParams,
	assertSet,
	dropPending,
	DROPPED_WRAP,
	lockProvenKey,
	lockUserKey,
	replaceWraps,
	type Wrap,
} from 'services/KeyService';
import { dropKeyProofs } from 'services/RecoveryService';
import { exposeItems, exposeVaults } from 'services/VaultService';
import { assertWritable } from 'services/WireCloudPlanService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError, toBase64 } from 'utils/http';
import type { EmergencyContact, Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/// Emergency access (phase 6): an owner names a trusted person, who accepts;
/// the owner's client uploads sealed wraps for them (`view`: a vault grant
/// per private vault, `takeover`: an `emergency` key wrap); the person asks,
/// and after `waitDays` without a rejection (or at an early approval) the
/// wraps become `active`. Only the server enforces the wait.

export const MAX_CONTACTS = 5;
/// Invitations per owner and 24 hours: each one mails an address of the
/// owner's choice.
export const MAX_INVITES_PER_DAY = 10;
const DAY_MS = 86_400_000;
/// The states that carry wraps (or may get them).
const WRAPPABLE = ['accepted', 'ready', 'requested', 'rejected', 'granted'];

const notFound = () => new HttpError(404, ErrorCodes.EMERGENCY_NOT_FOUND);
const wrongState = () => new HttpError(409, ErrorCodes.EMERGENCY_STATE);
const link = () => `${(PUBLIC_URL ?? '').replace(/\/+$/, '')}/emergency`;

const waitEnds = (c: { requestedAt: Date | null; waitDays: number }) =>
	c.requestedAt && new Date(c.requestedAt.getTime() + c.waitDays * DAY_MS);

/// The contact row, locked (404 EM-NF without one).
async function lockContact(tx: Tx, id: string) {
	await tx.$queryRaw`SELECT id FROM EmergencyContact WHERE id = ${id} FOR UPDATE`;
	const found = await tx.emergencyContact.findUnique({ where: { id } });
	if (!found) throw notFound();
	return found;
}

/// Deletes the contact's wraps; for a granted `view` contact its vaults
/// count as exposed: the person had their keys.
async function dropWraps(tx: Tx, c: EmergencyContact) {
	if (c.state === 'granted' && c.kind === 'view') {
		const grants = await tx.vaultGrant.findMany({
			where: { emergencyContactId: c.id },
			select: { vaultId: true },
		});
		await exposeVaults(tx, { id: { in: grants.map((g) => g.vaultId) } });
	}
	await tx.vaultGrant.deleteMany({ where: { emergencyContactId: c.id } });
	await tx.userKeyWrap.deleteMany({ where: { emergencyContactId: c.id } });
}

/// One mail of the contact, to the owner or to the trusted person (the
/// invited address while nobody has accepted). Names and dates only.
async function notify(
	kind: EmergencyMailKind,
	id: string,
	toOwner: boolean,
	extra: Record<string, unknown> = {}
) {
	if (!SMTP_HOST) return;
	const c = await prisma.emergencyContact.findUnique({
		where: { id },
		include: { owner: true, grantee: true },
	});
	if (!c) return;
	const to = toOwner ? c.owner : c.grantee;
	const ends = waitEnds(c);
	await sendEmergencyMail(
		kind,
		to?.email ?? c.email,
		toLocale(to?.locale ?? c.owner.locale) ?? 'en',
		{
			owner: c.owner.name,
			grantee: c.grantee?.name ?? c.email,
			kind: c.kind,
			waitDays: c.waitDays,
			waitEnds:
				ends &&
				`${ends.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
			link: link(),
			toOwner,
			...extra,
		}
	);
}

const publicKey = (key: { keyId: number; publicKey: Uint8Array } | null) =>
	key && { keyId: key.keyId, publicKey: toBase64(key.publicKey) };

const contactDto = (c: EmergencyContact) => ({
	id: c.id,
	kind: c.kind,
	waitDays: c.waitDays,
	state: c.state,
	createdAt: c.createdAt,
	acceptedAt: c.acceptedAt,
	readyAt: c.readyAt,
	requestedAt: c.requestedAt,
	waitEndsAt: c.state === 'requested' ? waitEnds(c) : null,
	rejectedAt: c.rejectedAt,
	grantedAt: c.grantedAt,
	revokedAt: c.revokedAt,
});

/// The caller's contacts as owner (`contacts`) and the contacts that name
/// them (`trusted`, with an open invitation to their address). `stale`: the
/// uploaded wraps no longer fit (a key of either side changed, a private
/// vault was added, deleted or rotated): the owner's client uploads anew.
/// A granted `takeover` contact carries its wrap (`account`).
export async function list(userId: string) {
	const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
	const [mine, trusted, ownKey, vaults] = await Promise.all([
		prisma.emergencyContact.findMany({
			where: { ownerId: userId },
			include: {
				grantee: { include: { keys: true } },
				vaultGrants: { select: { vaultId: true, keyVersion: true } },
				keyWraps: { select: { keyId: true } },
			},
			orderBy: { createdAt: 'asc' },
		}),
		prisma.emergencyContact.findMany({
			where: {
				OR: [
					{ granteeId: userId },
					{
						granteeId: null,
						state: 'invited',
						email: user.email.toLowerCase(),
					},
				],
			},
			include: {
				owner: { include: { keys: true } },
				keyWraps: { where: { state: 'active' } },
			},
			orderBy: { createdAt: 'asc' },
		}),
		prisma.userKeys.findUnique({ where: { userId } }),
		prisma.vault.findMany({
			where: { ownerUserId: userId, dataFor: null },
			select: { id: true, keyVersion: true },
		}),
	]);
	const current = vaults.map((v) => `${v.id}:${v.keyVersion}`).sort();
	const stale = (c: (typeof mine)[number]) => {
		if (!c.readyAt || c.state === 'revoked') return false;
		if (
			c.granteeKeyId !== c.grantee?.keys?.keyId ||
			c.ownerKeyId !== ownKey?.keyId
		) {
			return true;
		}
		if (c.kind === 'takeover') {
			return !c.keyWraps.some((w) => w.keyId === ownKey?.keyId);
		}
		const given = c.vaultGrants
			.map((g) => `${g.vaultId}:${g.keyVersion}`)
			.sort();
		return given.join() !== current.join();
	};
	return {
		contacts: mine.map((c) => ({
			...contactDto(c),
			email: c.email,
			grantee: c.grantee && {
				userId: c.grantee.id,
				name: c.grantee.name,
				email: c.grantee.email,
				key: publicKey(c.grantee.keys),
			},
			// The owner's own sealed pin; never in `trusted`.
			ownerPin: c.ownerPin,
			stale: stale(c),
		})),
		trusted: trusted.map((c) => {
			const [wrap] =
				c.state === 'granted' && c.kind === 'takeover'
					? c.keyWraps
					: [];
			return {
				...contactDto(c),
				owner: {
					userId: c.owner.id,
					name: c.owner.name,
					email: c.owner.email,
					key: publicKey(c.owner.keys),
				},
				account: wrap
					? { keyId: wrap.keyId, envelope: wrap.envelope }
					: null,
			};
		}),
	};
}

/// Names the account with `email` as a trusted person (state `invited`).
/// Any address: whoever signs in with it accepts, so the owner learns
/// nothing about which accounts exist. 403 EM-SELF for the own address, 409
/// EM-EX while an open contact has it, 409 EM-LIM at `MAX_CONTACTS` open
/// contacts, 429 RL after `MAX_INVITES_PER_DAY` in 24 hours. 409 EM-MAIL
/// without SMTP: the mail is the owner's only warning during the wait. An
/// earlier revoked contact with that address goes.
export async function invite(
	ownerId: string,
	input: { email: string; kind: string; waitDays: number }
) {
	if (!SMTP_HOST) throw new HttpError(409, ErrorCodes.EMERGENCY_MAIL);
	const email = input.email.trim().toLowerCase();
	const request = authRequest.getStore();
	const created = await prisma.$transaction(async (tx) => {
		// Serializes the owner's invitations (404 K-NF without keys).
		await lockUserKey(tx, ownerId);
		await assertWritable(tx, { userId: ownerId });
		const recent = await tx.auditEvent.count({
			// `orgId` null: the `(orgId, createdAt)` index serves the count.
			where: {
				orgId: null,
				actorUserId: ownerId,
				action: 'emergency.invite',
				createdAt: { gt: new Date(Date.now() - DAY_MS) },
			},
		});
		if (recent >= MAX_INVITES_PER_DAY) {
			throw new HttpError(429, ErrorCodes.RATE_LIMITED);
		}
		const owner = await tx.user.findUniqueOrThrow({
			where: { id: ownerId },
		});
		if (owner.email.toLowerCase() === email) {
			throw new HttpError(403, ErrorCodes.EMERGENCY_SELF);
		}
		const open = await tx.emergencyContact.findMany({
			where: { ownerId, state: { not: 'revoked' } },
			include: { grantee: { select: { email: true } } },
		});
		if (
			open.some(
				(c) =>
					c.email === email ||
					c.grantee?.email.toLowerCase() === email
			)
		) {
			throw new HttpError(409, ErrorCodes.EMERGENCY_EXISTS);
		}
		if (open.length >= MAX_CONTACTS) {
			throw new HttpError(409, ErrorCodes.EMERGENCY_LIMIT);
		}
		await tx.emergencyContact.deleteMany({
			where: { ownerId, email, state: 'revoked' },
		});
		const contact = await tx.emergencyContact.create({
			data: {
				ownerId,
				email,
				kind: input.kind,
				waitDays: input.waitDays,
				state: 'invited',
			},
		});
		await record(tx, {
			orgId: null,
			actorUserId: ownerId,
			action: 'emergency.invite',
			targetType: 'emergency',
			targetId: contact.id,
			data: { kind: input.kind, waitDays: input.waitDays },
			request,
		});
		return contact;
	});
	await notify('emergency-invited', created.id, false);
	return {
		...contactDto(created),
		email,
		grantee: null,
		ownerPin: null,
		stale: false,
	};
}

/// The invited person accepts with the account of the invited address
/// (404 EM-NF for anyone else). 409 EM-EX when they are an open contact of
/// the owner already, 404 K-NF without keys.
export async function accept(userId: string, id: string) {
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const c = await lockContact(tx, id);
		const user = await tx.user.findUniqueOrThrow({
			where: { id: userId },
			include: { keys: true },
		});
		if (c.granteeId === userId) throw wrongState();
		if (
			c.state !== 'invited' ||
			c.email !== user.email.toLowerCase() ||
			c.ownerId === userId
		) {
			throw notFound();
		}
		if (!user.keys) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
		const twice = await tx.emergencyContact.count({
			where: {
				ownerId: c.ownerId,
				granteeId: userId,
				state: { not: 'revoked' },
			},
		});
		if (twice) throw new HttpError(409, ErrorCodes.EMERGENCY_EXISTS);
		await tx.emergencyContact.update({
			where: { id },
			data: {
				granteeId: userId,
				state: 'accepted',
				acceptedAt: new Date(),
			},
		});
		await record(tx, {
			orgId: null,
			actorUserId: userId,
			action: 'emergency.accept',
			targetType: 'emergency',
			targetId: id,
			request,
		});
	});
	await notify('emergency-accepted', id, true);
}

/// The owner's client uploads the contact's wraps, replacing earlier ones
/// (`sealed`, or `active` while granted), all from the owner's proven
/// account key (403 K-PR) to the person's current account key
/// `granteeKeyId` (409 K-VER for another): for `view` exactly every own
/// private vault (no data vault) at its current key version (409 K-SET),
/// for `takeover` the account private key. The first upload makes the
/// contact `ready`. 409 EM-STATE before the acceptance and once revoked.
export async function putWraps(
	ownerId: string,
	provenKeyId: number,
	id: string,
	input: {
		granteeKeyId: number;
		vaults?: { vaultId: string; keyVersion: number; envelope: string }[];
		account?: { envelope: string };
	}
) {
	const request = authRequest.getStore();
	const first = await prisma.$transaction(
		async (tx) => {
			const key = await lockProvenKey(tx, ownerId, provenKeyId);
			const c = await lockContact(tx, id);
			if (c.ownerId !== ownerId) throw notFound();
			if (!WRAPPABLE.includes(c.state) || !c.granteeId) {
				throw wrongState();
			}
			if (
				(c.kind === 'view') !== Boolean(input.vaults) ||
				(c.kind === 'takeover') !== Boolean(input.account)
			) {
				throw new HttpError(
					400,
					ErrorCodes.INVALID_PAYLOAD,
					c.kind === 'view' ? 'vaults only' : 'account only'
				);
			}
			const granteeKey = await tx.userKeys.findUnique({
				where: { userId: c.granteeId },
			});
			if (granteeKey?.keyId !== input.granteeKeyId) {
				throw new HttpError(409, ErrorCodes.KEY_VERSION);
			}
			const state = c.state === 'granted' ? 'active' : 'sealed';
			await tx.vaultGrant.deleteMany({
				where: { emergencyContactId: id },
			});
			await tx.userKeyWrap.deleteMany({
				where: { emergencyContactId: id },
			});
			if (input.vaults) {
				// Locked: no vault goes or rotates before the commit.
				const vaults = await tx.$queryRaw<
					{ id: string; keyVersion: number }[]
				>`
					SELECT id, keyVersion FROM Vault
					WHERE ownerUserId = ${ownerId} AND dataFor IS NULL FOR UPDATE`;
				assertSet(
					vaults.map((v) => `${v.id}:${v.keyVersion}`),
					input.vaults.map((v) => `${v.vaultId}:${v.keyVersion}`)
				);
				await tx.vaultGrant.createMany({
					data: input.vaults.map((v) => ({
						vaultId: v.vaultId,
						granteeType: 'user',
						granteeId: c.granteeId!,
						role: 'read',
						keyVersion: v.keyVersion,
						envelope: v.envelope,
						state,
						emergencyContactId: id,
					})),
				});
			} else {
				await tx.userKeyWrap.create({
					data: {
						userId: ownerId,
						keyId: key.keyId,
						type: 'emergency',
						// No KDF: a wrap to the person's account key.
						kdfSalt: new Uint8Array(16),
						kdfParams: {},
						envelope: input.account!.envelope,
						state,
						emergencyContactId: id,
					},
				});
			}
			const first = c.state === 'accepted';
			await tx.emergencyContact.update({
				where: { id },
				data: {
					granteeKeyId: granteeKey.keyId,
					ownerKeyId: key.keyId,
					...(first && { state: 'ready', readyAt: new Date() }),
				},
			});
			await record(tx, {
				orgId: null,
				actorUserId: ownerId,
				action: 'emergency.ready',
				targetType: 'emergency',
				targetId: id,
				data: {
					renewed: !first,
					vaults: input.vaults?.length ?? 0,
					ownerKeyId: key.keyId,
					granteeKeyId: granteeKey.keyId,
				},
				request,
			});
			return first;
		},
		{ timeout: 60_000 }
	);
	// The person may now ask for access.
	if (first) await notify('emergency-ready', id, false);
}

/// The owner stores the pin of the person's account key it compared
/// (sealed with its user data key, opaque here): from the acceptance on,
/// until revoked (409 EM-STATE otherwise). Only the owner (404 EM-NF).
export async function setPin(ownerId: string, id: string, pin: string) {
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const c = await lockContact(tx, id);
		if (c.ownerId !== ownerId) throw notFound();
		if (!WRAPPABLE.includes(c.state) || !c.granteeId) throw wrongState();
		await tx.emergencyContact.update({
			where: { id },
			data: { ownerPin: pin },
		});
		await record(tx, {
			orgId: null,
			actorUserId: ownerId,
			action: 'emergency.pin',
			targetType: 'emergency',
			targetId: id,
			request,
		});
	});
}

/// The trusted person asks for access (`ready` or `rejected` → `requested`,
/// 409 EM-STATE otherwise); the wait starts and the owner hears at once.
export async function requestAccess(userId: string, id: string) {
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const c = await lockContact(tx, id);
		if (c.granteeId !== userId) throw notFound();
		if (c.state !== 'ready' && c.state !== 'rejected') throw wrongState();
		await tx.emergencyContact.update({
			where: { id },
			data: {
				state: 'requested',
				requestedAt: new Date(),
				remindedAt: null,
			},
		});
		await record(tx, {
			orgId: null,
			actorUserId: userId,
			action: 'emergency.request',
			targetType: 'emergency',
			targetId: id,
			data: { waitDays: c.waitDays },
			request,
		});
	});
	await notify('emergency-requested', id, true);
}

/// The owner rejects a request (`requested` → `rejected`, 409 EM-STATE
/// otherwise): the wraps stay sealed, the person may ask again.
export async function reject(ownerId: string, id: string) {
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const c = await lockContact(tx, id);
		if (c.ownerId !== ownerId) throw notFound();
		if (c.state !== 'requested') throw wrongState();
		await tx.emergencyContact.update({
			where: { id },
			data: { state: 'rejected', rejectedAt: new Date() },
		});
		await record(tx, {
			orgId: null,
			actorUserId: ownerId,
			action: 'emergency.reject',
			targetType: 'emergency',
			targetId: id,
			request,
		});
	});
	await notify('emergency-rejected', id, false);
}

/// `requested` → `granted`: the sealed wraps become `active`. `by`: the
/// owner approving early, or null for the timer at the end of the wait
/// (only when `requestedAt + waitDays` <= `now`). False when the contact
/// was no longer (due to be) granted.
async function grant(id: string, by: string | null, now: Date) {
	const request = by ? authRequest.getStore() : undefined;
	const granted = await prisma.$transaction(async (tx) => {
		const c = await lockContact(tx, id);
		if (by !== null && c.ownerId !== by) throw notFound();
		if (c.state !== 'requested') return false;
		if (by === null && waitEnds(c)! > now) return false;
		await tx.emergencyContact.update({
			where: { id },
			data: { state: 'granted', grantedAt: now },
		});
		const active = {
			where: { emergencyContactId: id },
			data: { state: 'active' },
		};
		await tx.vaultGrant.updateMany(active);
		await tx.userKeyWrap.updateMany(active);
		await record(tx, {
			orgId: null,
			actorUserId: by,
			action: 'emergency.grant',
			targetType: 'emergency',
			targetId: id,
			data: { early: by !== null },
			request,
		});
		return true;
	});
	if (!granted) return false;
	await notify('emergency-granted', id, false);
	await notify('emergency-granted', id, true);
	return true;
}

/// The owner approves a request early (409 EM-STATE unless `requested`).
export async function approve(ownerId: string, id: string) {
	if (!(await grant(id, ownerId, new Date()))) throw wrongState();
}

/// The timer (every 5 minutes; `now` injectable for tests): grants the
/// requests whose wait has passed and reminds the owner halfway through.
export async function tick(now = new Date()) {
	const requested = await prisma.emergencyContact.findMany({
		where: { state: 'requested' },
	});
	for (const c of requested) {
		if (waitEnds(c)! <= now) {
			await grant(c.id, null, now);
			continue;
		}
		const half = c.requestedAt!.getTime() + (c.waitDays * DAY_MS) / 2;
		if (c.remindedAt || half > now.getTime()) continue;
		const { count } = await prisma.emergencyContact.updateMany({
			where: { id: c.id, state: 'requested', remindedAt: null },
			data: { remindedAt: now },
		});
		if (count === 1) await notify('emergency-reminder', c.id, true);
	}
}

/// Test route only: the wait of a request is over at once (owner or person,
/// 404 EM-NF for others, 409 EM-STATE unless `requested`), then `tick`.
export async function elapse(userId: string, id: string) {
	const c = await prisma.emergencyContact.findUnique({ where: { id } });
	if (!c || (c.ownerId !== userId && c.granteeId !== userId)) {
		throw notFound();
	}
	if (c.state !== 'requested') throw wrongState();
	await prisma.emergencyContact.update({
		where: { id },
		data: { requestedAt: new Date(Date.now() - c.waitDays * DAY_MS - 1) },
	});
	await tick();
}

/// Ends a contact in any open state: the owner revokes, the person (or the
/// invited address) declines or leaves. The wraps go at once, sealed or
/// active; the vaults of a granted `view` contact count as exposed. 409
/// EM-STATE once revoked. The person (or the invited address) is mailed.
export async function revoke(userId: string, id: string) {
	const request = authRequest.getStore();
	const by = await prisma.$transaction(async (tx) => {
		const c = await lockContact(tx, id);
		const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
		const byOwner = c.ownerId === userId;
		const invitee =
			c.state === 'invited' && c.email === user.email.toLowerCase();
		if (!byOwner && c.granteeId !== userId && !invitee) throw notFound();
		if (c.state === 'revoked') throw wrongState();
		await dropWraps(tx, c);
		await tx.emergencyContact.update({
			where: { id },
			data: { state: 'revoked', revokedAt: new Date() },
		});
		await record(tx, {
			orgId: null,
			actorUserId: userId,
			action: 'emergency.revoke',
			targetType: 'emergency',
			targetId: id,
			data: { by: byOwner ? 'owner' : 'grantee', state: c.state },
			request,
		});
		return byOwner ? 'owner' : 'grantee';
	});
	await notify('emergency-revoked', id, false, { cause: by });
}

/// Where a takeover challenge is kept: bound to the contact (and so to its
/// owner) and the session, apart from the session's own proof.
const challengeSession = (id: string, sessionId: string) =>
	`emergency:${id}:${sessionId}`;

/// The granted `takeover` contact of `userId` (404 EM-NF, 409 EM-STATE).
function assertTakeover(c: EmergencyContact | null, userId: string) {
	if (!c || c.granteeId !== userId) throw notFound();
	if (c.kind !== 'takeover' || c.state !== 'granted') throw wrongState();
	return c;
}

/// The challenge the person answers with the owner's private key: like the
/// own proof of possession, bound to the session, but for the owner's key
/// and kept apart from the session's own proof.
export async function takeoverChallenge(
	userId: string,
	sessionId: string,
	id: string
) {
	const c = assertTakeover(
		await prisma.emergencyContact.findUnique({ where: { id } }),
		userId
	);
	return createChallenge(c.ownerId, challengeSession(id, sessionId));
}

/// The person with a granted `takeover` contact sets a new master password
/// for the owner's account, as an account recovery ends: proof of the
/// owner's active key (403 K-PF), then the owner's password and recovery
/// code wraps and pending key are replaced by `password`, every session of
/// the owner ends, the membership keys need the orgs' recovery, item grants
/// others gave the owner go (their items marked `keyStale`), and this
/// and every other contact of the owner end (`revoked`). The login password
/// stays.
export async function takeover(
	userId: string,
	sessionId: string,
	id: string,
	input: { challengeId: string; tag: string; password: Wrap }
) {
	// The owner never changes: the transaction needs no read before its locks.
	const { ownerId } = assertTakeover(
		await prisma.emergencyContact.findUnique({ where: { id } }),
		userId
	);
	assertKdfParams(input.password.kdfParams);
	const keyId = await consumeChallenge(
		challengeSession(id, sessionId),
		input.challengeId,
		input.tag
	);
	const request = authRequest.getStore();
	const ended = await prisma.$transaction(async (tx) => {
		// Locks first, the owner's key row before the contacts (as in
		// `putWraps`): under REPEATABLE READ the first plain read starts the
		// snapshot, so every check below sees what committed before the locks
		// (a revoke, a grant, an invitation).
		const key = await lockUserKey(tx, ownerId);
		await tx.$queryRaw`
			SELECT id FROM EmergencyContact WHERE ownerId = ${ownerId} FOR UPDATE`;
		const c = assertTakeover(
			await tx.emergencyContact.findUnique({ where: { id } }),
			userId
		);
		// A challenge made for a key that is no longer the active one.
		if (key.keyId !== keyId) {
			throw new HttpError(403, ErrorCodes.KEY_PROOF_FAILED);
		}
		await dropPending(tx, c.ownerId);
		await replaceWraps(tx, c.ownerId, keyId, 'password', [input.password]);
		await replaceWraps(tx, c.ownerId, keyId, 'recovery_code', []);
		await dropKeyProofs(tx, c.ownerId, true);
		// Org data never comes through emergency access: the membership keys
		// need the org's recovery (2c, to the active key), as after an
		// account recovery. Team keys, org keys and grants wrapped to them
		// follow the membership.
		await tx.membershipKey.updateMany({
			where: { userId: c.ownerId },
			data: { privateWrap: DROPPED_WRAP },
		});
		// Items others shared with the owner were their choice, not the
		// owner's to hand on: the grants go, the sharers share again.
		const toOwner: Prisma.ItemGrantWhereInput = {
			granteeType: 'user',
			granteeId: c.ownerId,
		};
		await exposeItems(tx, toOwner);
		await tx.itemGrant.deleteMany({ where: toOwner });
		// This contact is used up; every other one of the owner ends too.
		const open = await tx.emergencyContact.findMany({
			where: { ownerId: c.ownerId, state: { not: 'revoked' } },
		});
		for (const other of open) {
			await dropWraps(tx, other);
			if (other.id === id) continue;
			await record(tx, {
				orgId: null,
				actorUserId: userId,
				action: 'emergency.revoke',
				targetType: 'emergency',
				targetId: other.id,
				data: { by: 'takeover', state: other.state },
				request,
			});
		}
		await tx.emergencyContact.updateMany({
			where: { ownerId: c.ownerId, state: { not: 'revoked' } },
			data: { state: 'revoked', revokedAt: new Date() },
		});
		await record(tx, {
			orgId: null,
			actorUserId: userId,
			action: 'emergency.takeover',
			targetType: 'user',
			targetId: c.ownerId,
			data: { contactId: id, keyId },
			request,
		});
		return open.filter((o) => o.id !== id).map((o) => o.id);
	});
	await notify('emergency-takeover', id, true);
	await notify('emergency-takeover', id, false);
	for (const other of ended) {
		await notify('emergency-revoked', other, false, { cause: 'takeover' });
	}
}
