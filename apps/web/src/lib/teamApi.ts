import { apiFetch } from './http';

/// Teams of an organisation. The sync names them (`OrgDto.teams`); these are
/// the routes that change them. Only owners and admins manage teams; a member
/// may leave one (not the all-members team). A team with vault grants cannot
/// be deleted (`T-VG`).

export type TeamGrantBody =
	| { granteeType: 'member'; granteeId: string; envelope: string }
	// A wrap to the org key names the org key id it was made for.
	| {
			granteeType: 'org';
			granteeId: string;
			envelope: string;
			orgKeyId: number;
	  };
/// The team key: the own member wrap and, exactly while D36 is on, the org
/// wrap.
export type TeamKeyBody = {
	keyId: number;
	publicKey: string;
	grants: TeamGrantBody[];
};
export type TeamMemberDto = {
	memberId: string;
	userId: string;
	name: string;
	email: string;
	key: null | { keyId: number; publicKey: string };
	teamKeyGranted: boolean;
};

const enc = encodeURIComponent;
const team = (teamId: string) => `/api/v1/teams/${enc(teamId)}`;

/// `id` is a UUIDv7 from the client: the wraps of the team key name it.
export const createTeam = (
	orgId: string,
	body: { id: string; name: string; key: TeamKeyBody }
) =>
	apiFetch<unknown>(`/api/v1/orgs/${enc(orgId)}/teams`, {
		method: 'POST',
		body,
	});

/// The first key of a team without one (the all-members team).
export const putTeamKeys = (teamId: string, body: TeamKeyBody) =>
	apiFetch<void>(`${team(teamId)}/keys`, { method: 'PUT', body });

export const renameTeam = (teamId: string, name: string) =>
	apiFetch<void>(team(teamId), { method: 'PATCH', body: { name } });

export const deleteTeam = (teamId: string) =>
	apiFetch<void>(team(teamId), { method: 'DELETE' });

/// `keyHeldByActive` (owners and admins of an org from WireCloud): false
/// while the team key exists but no active member holds it.
export const listTeams = (orgId: string) =>
	apiFetch<{ id: string; keyHeldByActive?: boolean }[]>(
		`/api/v1/orgs/${enc(orgId)}/teams`
	);

export const listTeamMembers = (teamId: string) =>
	apiFetch<TeamMemberDto[]>(`${team(teamId)}/members`);

export const addTeamMember = (teamId: string, memberId: string) =>
	apiFetch<void>(`${team(teamId)}/members`, {
		method: 'POST',
		body: { memberId },
	});

/// Removes a member, or with the own member id leaves the team.
export const removeTeamMember = (teamId: string, memberId: string) =>
	apiFetch<void>(`${team(teamId)}/members/${enc(memberId)}`, {
		method: 'DELETE',
	});
