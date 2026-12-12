import { defineStore } from 'pinia';
import { ref } from 'vue';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { errorCode } from '../lib/errors';
import { singleFlight } from '../lib/singleFlight';
import * as teamApi from '../lib/teamApi';
import type { TeamGrantBody, TeamKeyBody } from '../lib/teamApi';
import { uuidv7 } from '../lib/uuid';
import { fromB64, toB64, type OrgDto, type TeamDto } from '../lib/vaultApi';
import { useItemsStore } from './items';
import { useOrgsStore } from './orgs';
import { useVaultStore } from './vault';

/// - `ready`: the team key is open on this client
/// - `needs-team-key`: an owner or admin sees a team without a key, but only
///   the all-members team or a team they are a member of (at first, or after
///   its last holder left); this client creates it after the next sync
/// - `waiting-team-key`: no team key open here (not granted yet, or not a
///   team the user can open)
export type TeamStatus = 'ready' | 'needs-team-key' | 'waiting-team-key';
export type TeamInfo = TeamDto & { orgId: string; status: TeamStatus };

/// How a team key opened: with the own member wrap (`via: 'member'`, opened by
/// the membership key `parent` of `orgId`) or with the org wrap (`via: 'org'`,
/// opened by the org key `parent` of `orgId`). `envelope`, `keyId` and the
/// verified `publicKey` tell whether the next sync still names the same key.
export type TeamKeyRef = {
	handle: number;
	orgId: string;
	via: 'member' | 'org';
	parent: number;
	envelope: string;
	keyId: number;
	publicKey: string;
};

// Team keys created by the client always have keyId 1; rotation raises it.
const KEY_ID = 1;

export const useTeamsStore = defineStore('teams', () => {
	const list = ref<TeamInfo[]>([]);
	// Internal: open team keys by team id, freed by `clear`.
	let keys = new Map<string, TeamKeyRef>();
	// Raised by `clear`, like the orgs store's.
	let epoch = 0;

	const proven = <T>(action: () => Promise<T>) =>
		useVaultStore().withProof(action);
	const release = (handle: number) =>
		void crypto.releaseKey(handle).catch(() => {});

	/// Opens the team keys of a sync, after the orgs store opened the
	/// membership and org keys of `next`. A key opens only through the chain of
	/// the org whose sync names it, and only if its public half is the one the
	/// sync names; otherwise the team stays without a handle.
	async function openKeys(next: OrgDto[]) {
		const mine = epoch;
		const orgs = useOrgsStore();
		const nextKeys = new Map<string, TeamKeyRef>();
		const fresh: number[] = [];
		for (const org of next) {
			const paths = [
				{
					via: 'member' as const,
					parent: orgs.membershipHandle(org.id),
					granteeId: org.membership.memberId,
					envelope: (k: NonNullable<TeamDto['key']>) => k.grant,
				},
				{
					via: 'org' as const,
					parent: orgs.orgKeyHandle(org.id),
					granteeId: org.id,
					envelope: (k: NonNullable<TeamDto['key']>) => k.orgGrant,
				},
			];
			for (const team of org.teams) {
				const key = team.key;
				// A team id named twice keeps the first chain that opened it.
				if (!key || nextKeys.has(team.id)) continue;
				for (const path of paths) {
					const envelope = path.envelope(key)?.envelope;
					const parent = path.parent;
					if (parent === undefined || !envelope) continue;
					const named = {
						orgId: org.id,
						via: path.via,
						parent,
						envelope,
						keyId: key.keyId,
						publicKey: key.publicKey,
					};
					const old = keys.get(team.id);
					if (
						old?.orgId === named.orgId &&
						old.via === named.via &&
						old.parent === named.parent &&
						old.envelope === named.envelope &&
						old.keyId === named.keyId &&
						old.publicKey === named.publicKey
					) {
						nextKeys.set(team.id, old);
						break;
					}
					try {
						const handle = await orgs.openKey(
							() =>
								crypto.unwrapTeamKey(
									parent,
									envelope,
									team.id,
									key.keyId,
									path.via,
									path.granteeId
								),
							key.publicKey
						);
						fresh.push(handle);
						nextKeys.set(team.id, { ...named, handle });
						break;
					} catch {
						// Try the other path; without one the team waits.
					}
				}
			}
		}
		if (mine !== epoch) {
			fresh.forEach(release);
			return;
		}
		const kept = new Set([...nextKeys.values()].map((k) => k.handle));
		for (const k of keys.values())
			if (!kept.has(k.handle)) release(k.handle);
		keys = nextKeys;
		list.value = next.flatMap((org) =>
			org.teams.map((team) => ({
				...team,
				orgId: org.id,
				status: keys.has(team.id)
					? 'ready'
					: org.role !== 'member' &&
						  !team.key &&
						  (team.kind === 'all' || team.isMember)
						? 'needs-team-key'
						: 'waiting-team-key',
			}))
		);
	}

	const teams = (orgId: string) =>
		list.value.filter((t) => t.orgId === orgId);
	const teamKey = (teamId: string) => keys.get(teamId);
	const teamKeyHandle = (teamId: string) => keys.get(teamId)?.handle;

	/// A new team key for `teamId` of `orgId`, wrapped to the own opened
	/// membership key and, with D36 on, to the opened org key; `send` gets the
	/// body. The key's handle is freed afterwards: the next sync opens it.
	async function withNewKey<T>(
		teamId: string,
		orgId: string,
		send: (key: TeamKeyBody) => Promise<T>
	) {
		const orgs = useOrgsStore();
		const org = orgs.orgs.find((o) => o.id === orgId);
		const own = orgs.membershipHandle(orgId);
		const orgKey = org?.policy.adminsSeeAllVaults
			? orgs.openedOrgKey(orgId)
			: null;
		if (!org || own === undefined || orgKey === undefined)
			throw new Error('ORG_NOT_READY');
		// Never an org wrap to a stale org key: whoever lost it could open it.
		if (orgKey && org.orgKey?.stale) throw new Error('RO-ORD');
		const memberId = org.membership.memberId;
		const pair = await crypto.newKeyPair();
		try {
			const wrap = (to: Uint8Array, type: 'member' | 'org', id: string) =>
				crypto.wrapTeamKey(pair.handle, to, teamId, KEY_ID, type, id);
			const grants: TeamGrantBody[] = [
				{
					granteeType: 'member',
					granteeId: memberId,
					// Only ever the own key as opened, never one from the server.
					envelope: await wrap(
						await crypto.publicKeyOf(own),
						'member',
						memberId
					),
				},
			];
			if (orgKey)
				grants.push({
					granteeType: 'org',
					granteeId: orgId,
					// The org key as opened and verified, in its version.
					envelope: await wrap(
						fromB64(orgKey.publicKey),
						'org',
						orgId
					),
					orgKeyId: orgKey.keyId,
				});
			return await send({
				keyId: KEY_ID,
				publicKey: toB64(pair.publicKey),
				grants,
			});
		} finally {
			release(pair.handle);
		}
	}

	/// Creates a team of `orgId` (owners and admins) with its key, then loads
	/// again. Returns its id.
	async function createTeam(orgId: string, name: string) {
		const id = uuidv7();
		await withNewKey(id, orgId, (key) =>
			proven(() => teamApi.createTeam(orgId, { id, name, key }))
		);
		await useItemsStore().load();
		return id;
	}

	// A second sync waits for a key creation still running for the same team
	// instead of sending it again (409).
	const creating = singleFlight();

	/// For `orgs.afterSync`: an owner or admin creates the key of a team
	/// without one. 409 T-KE means another client was first.
	async function createMissingKeys() {
		let changed = false;
		let failure: unknown = null;
		for (const team of list.value) {
			if (team.status !== 'needs-team-key') continue;
			try {
				await creating(team.id, () =>
					withNewKey(team.id, team.orgId, (key) =>
						proven(() => teamApi.putTeamKeys(team.id, key))
					)
				);
				changed = true;
			} catch (error) {
				// Without an open chain (ORG_NOT_READY) or while the org key is
				// stale, or the own membership key (RO-ORD), it waits for a later sync.
				if (errorCode(error) === 'T-KE') changed = true;
				else if (!(
					error instanceof Error &&
					['ORG_NOT_READY', 'RO-ORD'].includes(
						errorCode(error) ?? error.message
					)
				))
					failure ??= error;
			}
		}
		return { changed, failure };
	}

	function find(teamId: string) {
		const team = list.value.find((t) => t.id === teamId);
		if (!team) throw new Error('TEAM_NOT_FOUND');
		return team;
	}

	async function addMember(teamId: string, memberId: string) {
		find(teamId);
		await proven(() => teamApi.addTeamMember(teamId, memberId));
		// The reload fulfils the new member's team_key request if it can.
		await useItemsStore().load();
	}

	async function removeMember(teamId: string, memberId: string) {
		find(teamId);
		await proven(() => teamApi.removeTeamMember(teamId, memberId));
		await useItemsStore().load();
	}

	async function leave(teamId: string) {
		const { orgId } = find(teamId);
		const org = useOrgsStore().orgs.find((o) => o.id === orgId);
		if (!org) throw new Error('TEAM_NOT_FOUND');
		await removeMember(teamId, org.membership.memberId);
	}

	/// On lock and sign-out (through the orgs store): frees the team keys and
	/// stops an opening that is still running.
	function clear() {
		epoch++;
		for (const k of keys.values()) release(k.handle);
		keys = new Map();
		list.value = [];
	}

	async function renameTeam(teamId: string, name: string) {
		await proven(() => teamApi.renameTeam(teamId, name));
		await useItemsStore().load();
	}

	async function deleteTeam(teamId: string) {
		await proven(() => teamApi.deleteTeam(teamId));
		await useItemsStore().load();
	}

	return {
		teams,
		teamKey,
		teamKeyHandle,
		openKeys,
		createTeam,
		createMissingKeys,
		addMember,
		removeMember,
		leave,
		renameTeam,
		deleteTeam,
		clear,
	};
});
