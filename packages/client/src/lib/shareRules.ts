import type { MemberDto } from './orgApi';
import type { ItemGrantDto, PersonDto, TeamDto } from './vaultApi';
import type {
	DecryptedItem,
	ShareTarget,
	useItemsStore,
} from '../stores/items';

/// Who may share an item, and with whom: the rules of the web app's
/// ShareItemDialog and the mobile app's M-Eintrag-teilen. The server checks
/// them again.

type Items = Pick<ReturnType<typeof useItemsStore>, 'vaults' | 'shared'>;
type Key = { keyId: number; publicKey: string } | null | undefined;

/// Someone an item can go to, with the key the client would wrap the item
/// key to; no key: not yet (the member has none).
export type Candidate = {
	type: ShareTarget['granteeType'];
	id: string;
	name: string;
	email: string | null;
	key: string | null;
};

/// Only who manages the item's vault, never a trashed item or one shared
/// with the user, not in a vault WireCloud suspended, and not while the app
/// only reads (the mobile app's M-Update).
export function canShare(items: Items, entry: DecryptedItem, readOnly = false) {
	if (readOnly || entry.deletedAt || items.shared.has(entry.id)) return false;
	const vault = items.vaults.find((v) => v.id === entry.vaultId);
	return vault?.role === 'manage' && !vault.suspended;
}

/// Recipients as the key routes list them: the members and teams of the
/// vault's org, or (a private vault) the people of the own orgs; never the
/// user, service accounts, a stale team key (RO-ORD) or someone who has a
/// grant already. `allMembers` names the org's all-members team.
export function shareCandidates(input: {
	orgId: string | null | undefined;
	members: MemberDto[];
	people: PersonDto[];
	teams: TeamDto[];
	grants: ItemGrantDto[];
	me: string | undefined;
	allMembers: string;
}): Candidate[] {
	const have = new Set(input.grants.map((g) => g.granteeId));
	if (!input.orgId)
		return input.people
			.filter((p) => p.userId !== input.me && !have.has(p.userId))
			.map((p) => ({
				type: 'user',
				id: p.userId,
				name: p.name || p.email,
				email: p.email,
				key: p.key?.publicKey ?? null,
			}));
	return [
		...input.members
			.filter(
				(m) =>
					!m.service && m.userId !== input.me && !have.has(m.memberId)
			)
			.map((m) => ({
				type: 'member' as const,
				id: m.memberId,
				name: m.name || m.email,
				email: m.email,
				key: m.key?.publicKey ?? null,
			})),
		...input.teams
			.filter((x) => x.key && !x.key.stale && !have.has(x.id))
			.map((x) => ({
				type: 'team' as const,
				id: x.id,
				name: x.kind === 'all' ? input.allMembers : x.name,
				email: null,
				key: x.key!.publicKey,
			})),
	];
}

/// The key a grant's item key is wrapped to, while the key routes still
/// list it; `changed`: they list another key now (the item gets a new key),
/// so no fingerprint that could be taken for the grant's.
export function grantKey(
	g: ItemGrantDto,
	input: { members: MemberDto[]; people: PersonDto[]; teams: TeamDto[] }
) {
	const key: Key =
		g.granteeType === 'member'
			? input.members.find((m) => m.memberId === g.granteeId)?.key
			: g.granteeType === 'user'
				? input.people.find((p) => p.userId === g.granteeId)?.key
				: input.teams.find((x) => x.id === g.granteeId)?.key;
	return {
		publicKey: key?.keyId === g.granteeKeyId ? key.publicKey : null,
		changed: !!key && key.keyId !== g.granteeKeyId,
	};
}
