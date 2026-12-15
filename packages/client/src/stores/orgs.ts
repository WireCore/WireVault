import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { authClient } from '../lib/authClient';
import { errorCode } from '../lib/errors';
import { orgCall } from '../lib/orgAuth';
import * as orgApi from '../lib/orgApi';
import type { KeyRequestDto, MemberDto } from '../lib/orgApi';
import { singleFlight } from '../lib/singleFlight';
import * as api from '../lib/vaultApi';
import { fromB64, toB64, type OrgDto } from '../lib/vaultApi';
import { useItemsStore } from './items';
import { useRotationStore } from './rotation';
import { useSessionStore } from './session';
import { useTeamsStore } from './teams';
import { useVaultStore } from './vault';

/// - `needs-membership-key`: this client creates it after the next sync
/// - `needs-org-keys`: owner or admin of an org without keys (created likewise)
/// - `waiting-org-key`: owner or admin until another one grants the org key
export type OrgStatus =
	'ready' | 'needs-membership-key' | 'needs-org-keys' | 'waiting-org-key';
export type OrgInfo = OrgDto & { status: OrgStatus };

// Membership keys and new org keys have keyId 1; a rekey raises the org's.
const KEY_ID = 1;
const MAX_REQUESTS = 50;
const REQUEST_INTERVAL = 5 * 60_000;
const CLAIMED = ['O-KE', 'M-KE'];
// A membership key whose wrap the server dropped (emergency takeover).
const DROPPED_WRAP = '';
const SKIPPED = ['KR-GONE', 'KR-NF'];

function statusOf(org: OrgDto): OrgStatus {
	if (!org.membership.key) return 'needs-membership-key';
	if (org.role === 'member') return 'ready';
	if (!org.orgKey) return 'needs-org-keys';
	return org.orgKey.grant ? 'ready' : 'waiting-org-key';
}

// `envelope`, `keyId` and the verified `publicKey` (base64) tell whether the
// next sync still names the same key.
type Opened = {
	envelope: string;
	keyId: number;
	publicKey: string;
	handle: number;
};

export const useOrgsStore = defineStore('orgs', () => {
	const list = ref<OrgDto[]>([]);
	const orgs = computed<OrgInfo[]>(() =>
		list.value.map((o) => ({ ...o, status: statusOf(o) }))
	);
	// Kept apart, so that a timer pass does not wipe a key creation failure.
	const keyError = ref<unknown>(null);
	const requestError = ref<unknown>(null);
	// The last failure of key creation or of a key request pass.
	const lastError = computed(() => requestError.value ?? keyError.value);
	// Orgs whose membership key only a sealed account key opens.
	const locked = ref<string[]>([]);
	// Orgs whose membership key lost its wrap (an emergency takeover): only
	// the org recovery (2c) to the active key brings it back. Not tampering.
	const recoveryNeeded = computed(() =>
		list.value
			.filter((o) => o.membership.key?.privateWrap === DROPPED_WRAP)
			.map((o) => o.id)
	);
	// Internal: handles in the worker by org id, freed by `lockAll`.
	let members = new Map<string, Opened>();
	let orgKeys = new Map<string, Opened>();
	// Raised by `clear`, like the items store's.
	let epoch = 0;
	let timer: ReturnType<typeof setInterval> | undefined;

	const vault = () => useVaultStore();
	const userId = () => useSessionStore().user!.id;
	const proven = <T>(action: () => Promise<T>) => vault().withProof(action);
	const release = (handle: number) =>
		void crypto.releaseKey(handle).catch(() => {});

	// A private key whose public half is not the one the server names gets no
	// handle: others wrap to that public key.
	async function openKey(unwrap: () => Promise<number>, publicKey: string) {
		const handle = await unwrap();
		const actual = await crypto.publicKeyOf(handle).catch(() => undefined);
		if (actual && toB64(actual) === publicKey) return handle;
		release(handle);
		throw new Error('KEY_MISMATCH');
	}

	/// Opens the chain user key → membership key → org key for the orgs of a
	/// sync. Keys that are open already stay open. A key that does not open
	/// leaves its org without the handle; its vaults stay hidden.
	async function openChain(next: OrgDto[]) {
		const mine = epoch;
		const { handle: account } = vault().unlockedKeys();
		const uid = userId();
		const nextMembers = new Map<string, Opened>();
		const nextOrgKeys = new Map<string, Opened>();
		const nextLocked: string[] = [];
		// An older, sealed account key exists: a membership key the active
		// one does not open counts as locked, not broken.
		const sealed = vault().sealed.length > 0;
		const fresh: number[] = [];
		const reuse = async (
			old: Opened | undefined,
			named: Omit<Opened, 'handle'>,
			open: () => Promise<number>
		) => {
			if (
				old?.envelope === named.envelope &&
				old.keyId === named.keyId &&
				old.publicKey === named.publicKey
			)
				return old;
			// `open` checks the private key against `named.publicKey`.
			const handle = await open();
			fresh.push(handle);
			return { ...named, handle };
		};
		for (const org of next) {
			const key = org.membership.key;
			const orgKey = org.orgKey;
			// A dropped wrap waits for the org recovery (`recoveryNeeded`).
			if (!key || key.privateWrap === DROPPED_WRAP) continue;
			let member: Opened | undefined;
			try {
				member = await reuse(
					members.get(org.id),
					{
						envelope: key.privateWrap,
						keyId: key.keyId,
						publicKey: key.publicKey,
					},
					() =>
						openKey(
							() =>
								crypto.unwrapMembershipKey(
									account,
									key.privateWrap,
									uid,
									org.id,
									key.keyId
								),
							key.publicKey
						)
				);
				nextMembers.set(org.id, member);
				const memberHandle = member.handle;
				const grant = orgKey?.grant;
				if (!orgKey || !grant) continue;
				nextOrgKeys.set(
					org.id,
					await reuse(
						orgKeys.get(org.id),
						{
							envelope: grant.envelope,
							keyId: orgKey.keyId,
							publicKey: orgKey.publicKey,
						},
						() =>
							openKey(
								() =>
									crypto.unwrapOrgKey(
										memberHandle,
										grant.envelope,
										org.id,
										orgKey.keyId,
										org.membership.memberId
									),
								orgKey.publicKey
							)
					)
				);
			} catch {
				// Left without the handle, see above.
				if (!member && sealed) nextLocked.push(org.id);
			}
		}
		if (mine !== epoch) {
			fresh.forEach(release);
			return;
		}
		const kept = new Set(
			[...nextMembers.values(), ...nextOrgKeys.values()].map(
				(k) => k.handle
			)
		);
		for (const k of [...members.values(), ...orgKeys.values()])
			if (!kept.has(k.handle)) release(k.handle);
		members = nextMembers;
		orgKeys = nextOrgKeys;
		locked.value = nextLocked;
		list.value = next;
		await useTeamsStore().openKeys(next);
	}

	const membershipHandle = (orgId: string) => members.get(orgId)?.handle;
	const orgKeyHandle = (orgId: string) => orgKeys.get(orgId)?.handle;
	/// The org key as opened: handle, keyId and verified public key (base64).
	const openedOrgKey = (orgId: string) => orgKeys.get(orgId);

	/// The own membership key (unless `memberKey`, its opened public half, is
	/// given) and, with `withOrgKeys`, the org key wrapped to it. The new
	/// handles are freed: the next sync opens the stored keys like any other.
	async function createKeys(
		orgId: string,
		memberId: string,
		withOrgKeys: boolean,
		memberKey?: Uint8Array
	) {
		const { publicKey } = vault().unlockedKeys();
		const fresh: number[] = [];
		const pair = async () => {
			const created = await crypto.newKeyPair();
			fresh.push(created.handle);
			return created;
		};
		try {
			let membership:
				{ publicKey: string; privateWrap: string } | undefined;
			if (!memberKey) {
				const m = await pair();
				memberKey = m.publicKey;
				membership = {
					publicKey: toB64(m.publicKey),
					// Only ever to the verified user key, never one from the server.
					privateWrap: await crypto.wrapMembershipKey(
						m.handle,
						publicKey,
						userId(),
						orgId,
						KEY_ID
					),
				};
			}
			if (!withOrgKeys) {
				await proven(() =>
					orgApi.putMembershipKey(orgId, {
						keyId: KEY_ID,
						...membership!,
					})
				);
				return;
			}
			const o = await pair();
			const grant = {
				envelope: await crypto.wrapOrgKey(
					o.handle,
					memberKey,
					orgId,
					KEY_ID,
					memberId
				),
			};
			await proven(() =>
				orgApi.putOrgKeys(orgId, {
					keyId: KEY_ID,
					publicKey: toB64(o.publicKey),
					...(membership && { membership }),
					grant,
				})
			);
		} finally {
			fresh.forEach(release);
		}
	}

	async function resync() {
		const data = await proven(() => api.sync());
		await openChain(data.orgs);
	}

	// The afterSync of a second load waits for a key creation still running
	// for the same org instead of sending it again (409).
	const creating = singleFlight();

	/// After each load: creates missing membership keys and, for owners and
	/// admins, the keys of an org without any; then fulfils key requests.
	async function afterSync() {
		const mine = epoch;
		let changed = false;
		let failure: unknown = null;
		keyError.value = null;
		for (const org of list.value) {
			const withOrgKeys = org.role !== 'member' && !org.orgKey;
			const key = org.membership.key;
			const own = members.get(org.id);
			if (key && !withOrgKeys) continue;
			// The org key goes only to the own membership key as opened.
			if (key && !own) continue;
			try {
				await creating(org.id, async () =>
					createKeys(
						org.id,
						org.membership.memberId,
						withOrgKeys,
						own && (await crypto.publicKeyOf(own.handle))
					)
				);
				changed = true;
			} catch (error) {
				// Another client was first: its keys stand, the resync shows them.
				if (CLAIMED.includes(errorCode(error) ?? '')) changed = true;
				else failure ??= error;
			}
			if (mine !== epoch) return;
		}
		if (changed)
			await resync().catch((error: unknown) => {
				failure ??= error;
			});
		if (mine !== epoch) return;
		const teams = await useTeamsStore().createMissingKeys();
		failure ??= teams.failure;
		if (teams.changed && mine === epoch)
			await resync().catch((error: unknown) => {
				failure ??= error;
			});
		if (mine !== epoch) return;
		const recovery = await createRecoveryWraps();
		failure ??= recovery.failure;
		if (recovery.changed && mine === epoch)
			await resync().catch((error: unknown) => {
				failure ??= error;
			});
		if (mine === epoch) keyError.value = failure;
		await processKeyRequests();
		// Rotation needs the keys and requests above done.
		if (mine === epoch) void useRotationStore().run();
	}

	/// With recovery on, wraps the opened membership key to the org key of the
	/// sync once per org key (never to a stale one). A failure stays with its
	/// org: it is returned, nothing else waits for it.
	async function createRecoveryWraps() {
		const mine = epoch;
		let changed = false;
		let failure: unknown = null;
		for (const org of list.value) {
			const key = org.membership.key;
			const orgKey = org.orgKey;
			const own = members.get(org.id);
			if (
				!org.policy.recoveryEnabled ||
				!key ||
				!own ||
				own.keyId !== key.keyId ||
				!orgKey ||
				orgKey.stale ||
				key.recovery?.orgKeyId === orgKey.keyId
			)
				continue;
			try {
				// To the public key of the sync, with the key ids it names.
				const envelope = await crypto.wrapMembershipRecovery(
					own.handle,
					fromB64(orgKey.publicKey),
					org.id,
					orgKey.keyId,
					org.membership.memberId,
					key.keyId
				);
				if (mine !== epoch) return { changed, failure };
				await proven(() =>
					orgApi.putMembershipRecovery(org.id, {
						orgKeyId: orgKey.keyId,
						envelope,
					})
				);
				changed = true;
			} catch (error) {
				failure ??= error;
			}
		}
		return { changed, failure };
	}

	// Vault and team keys go to the org key the sync names (with its key id),
	// org and team keys to the membership key the members list shows for the
	// member the request names (`membersOf`, D38). Anything else the server
	// asks for is skipped.
	async function wrapFor(
		request: KeyRequestDto,
		membersOf: (orgId: string) => Promise<MemberDto[] | null>
	): Promise<{ envelope: string; orgKeyId?: number } | undefined> {
		const { member, vault: target, team } = request;
		// Never a key only the request names: it must be the listed one.
		const listedKey = async () => {
			if (!member) return;
			const key = (await membersOf(request.orgId))?.find(
				(m) => m.memberId === member.memberId
			)?.key;
			return key &&
				key.keyId === member.key.keyId &&
				key.publicKey === member.key.publicKey
				? fromB64(key.publicKey)
				: undefined;
		};
		const orgKey = list.value.find((o) => o.id === request.orgId)?.orgKey;
		// The org key of the sync, as the request names it; never a stale one
		// (whoever lost it could open what is wrapped to it).
		const toOrg =
			orgKey &&
			!orgKey.stale &&
			orgKey.keyId === request.org.keyId &&
			orgKey.publicKey === request.org.publicKey
				? orgKey
				: undefined;
		if (request.kind === 'org_key') {
			const key = orgKeys.get(request.orgId);
			// Only the org key this client opened and verified, in its version.
			if (
				!key ||
				!member ||
				key.keyId !== request.keyId ||
				key.publicKey !== request.org.publicKey
			)
				return;
			const to = await listedKey();
			if (!to) return;
			return {
				envelope: await crypto.wrapOrgKey(
					key.handle,
					to,
					request.orgId,
					request.keyId,
					member.memberId
				),
			};
		}
		if (request.kind === 'team_key' || request.kind === 'team_org') {
			const key = team && useTeamsStore().teamKey(team.id);
			// Only a team key opened through this org's chain, in the version
			// and with the public key the request names.
			if (
				!team ||
				!key ||
				key.orgId !== request.orgId ||
				key.keyId !== request.keyId ||
				key.keyId !== team.keyId ||
				key.publicKey !== team.publicKey
			)
				return;
			if (request.kind === 'team_key') {
				const to = await listedKey();
				return to && member
					? {
							envelope: await crypto.wrapTeamKey(
								key.handle,
								to,
								team.id,
								key.keyId,
								'member',
								member.memberId
							),
						}
					: undefined;
			}
			return toOrg
				? {
						envelope: await crypto.wrapTeamKey(
							key.handle,
							fromB64(toOrg.publicKey),
							team.id,
							key.keyId,
							'org',
							request.orgId
						),
						orgKeyId: toOrg.keyId,
					}
				: undefined;
		}
		if (request.kind !== 'vault_org' || !target) return;
		const items = useItemsStore();
		const vaultKey = items.vaultKey(target.id);
		// Never a private vault or one of another org: only a vault key opened
		// through this org's membership, team or org key, of a vault the user
		// manages (`vaultKey`: while it rotates only the new key from the link).
		const known = items.vaults.find((v) => v.id === target.id);
		if (
			!toOrg ||
			!vaultKey ||
			vaultKey.orgId !== request.orgId ||
			known?.role !== 'manage' ||
			vaultKey.version !== target.keyVersion
		)
			return;
		return {
			envelope: await crypto.wrapVaultKey(
				vaultKey.handle,
				fromB64(toOrg.publicKey),
				target.id,
				vaultKey.version
			),
			orgKeyId: toOrg.keyId,
		};
	}

	/// Fulfils what the server asks of this user, at most 50 per pass, without
	/// a click. A request this client cannot wrap (key not open) is left for
	/// another; one that went away meanwhile is skipped.
	async function processKeyRequests() {
		const mine = epoch;
		requestError.value = null;
		try {
			const requests = await proven(() => orgApi.listKeyRequests());
			// Each org's members list at most once per pass, and only when a
			// request needs it; one that does not load skips those requests.
			const lists = new Map<string, Promise<MemberDto[] | null>>();
			const membersOf = (orgId: string) => {
				let found = lists.get(orgId);
				if (!found) {
					found = proven(() => orgApi.listMembers(orgId)).catch(
						() => null
					);
					lists.set(orgId, found);
				}
				return found;
			};
			for (const request of requests.slice(0, MAX_REQUESTS)) {
				if (mine !== epoch) return;
				let wrap;
				try {
					wrap = await wrapFor(request, membersOf);
				} catch {
					// A malformed request (key encoding, length) is skipped.
					continue;
				}
				if (!wrap) continue;
				try {
					await proven(() =>
						orgApi.fulfilKeyRequest(request.id, wrap)
					);
				} catch (error) {
					if (!SKIPPED.includes(errorCode(error) ?? '')) throw error;
				}
			}
		} catch (error) {
			if (mine === epoch) requestError.value = error;
		}
	}

	/// Creates an organisation (the user becomes owner) with its keys and
	/// loads again. Returns its id.
	async function createOrg(name: string) {
		const base =
			name
				.normalize('NFKD')
				.replace(/\p{M}/gu, '')
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-+|-+$/g, '')
				.slice(0, 40) || 'org';
		// The slug is unique per instance, names may repeat.
		const suffix = Array.from(
			globalThis.crypto.getRandomValues(new Uint8Array(6)),
			(b) => (b % 36).toString(36)
		).join('');
		const data = await orgCall(() =>
			authClient.organization.create({
				name,
				slug: `${base}-${suffix}`,
			})
		);
		try {
			// The plugin answers with the creator as the only member.
			await createKeys(data.id, data.members[0]!.id, true);
		} catch (error) {
			// Another client of this user was first: its keys stand. Otherwise
			// `afterSync` of a later load creates them; the org shows already.
			if (!CLAIMED.includes(errorCode(error) ?? '')) {
				await useItemsStore()
					.load()
					.catch(() => {});
				throw error;
			}
		}
		await useItemsStore().load();
		return data.id;
	}

	// Runs only while unlocked: the vault store starts it and `clear` stops it.
	function start() {
		clearInterval(timer);
		timer = setInterval(() => void processKeyRequests(), REQUEST_INTERVAL);
	}

	/// On lock and sign-out; the handles themselves are freed by `lockAll`.
	function clear() {
		epoch++;
		clearInterval(timer);
		timer = undefined;
		list.value = [];
		locked.value = [];
		members = new Map();
		orgKeys = new Map();
		useTeamsStore().clear();
		useRotationStore().clear();
		keyError.value = null;
		requestError.value = null;
	}

	return {
		orgs,
		locked,
		recoveryNeeded,
		lastError,
		openChain,
		membershipHandle,
		orgKeyHandle,
		openedOrgKey,
		openKey,
		afterSync,
		processKeyRequests,
		createOrg,
		start,
		clear,
	};
});
