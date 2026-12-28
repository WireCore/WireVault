/// The `wc` claim WireCloud puts into the ID token and `userinfo` of a web
/// application (VERTRAG.md 6.2 and 10.4), and the event kinds of its admin
/// API (VERTRAG.md 7).

export const CONTRACT_VERSION = 1;
export const ROLE_KEYS = ['owner', 'admin', 'member'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

/// The event kinds of VERTRAG.md 7, in its order.
export const EVENT_TYPES = [
	'membership.revoked',
	'membership.role_changed',
	'team.deleted',
	'account.suspended',
	'account.deleted',
	'org.deleted',
	'membership.snapshot',
	'team.member_added',
	'team.member_removed',
	'org.suspended',
	'org.resumed',
] as const;

/// No key: no limit.
export type Limits = { vaults?: number; items?: number; members?: number };
export type Plan = { key: string; limits: Limits };
export type ContractMembership = {
	company: string;
	name: string;
	toolRole: RoleKey;
	teams: { id: string; name: string }[];
	plan: Plan | null;
};
export type Contract = {
	/// Without the companies of an unknown role.
	memberships: ContractMembership[];
	/// Companies skipped for their role; the caller logs them (`WC-UR`).
	unknownRoles: string[];
	privateAccess: boolean;
	privatePlan: Plan | null;
	teamsTruncated: boolean;
	/// The account's picture, a small data URL.
	image: string | null;
	/// `wc.error`: no access, with WireCloud's reason.
	error: string | null;
};

// Bounds as in WireTerm's claims.ts.
const MAX_ID = 191;
const MAX_NAME = 255;
const MAX_KEY = 64;
const MAX_MEMBERSHIPS = 100;
const MAX_TEAMS_TOTAL = 200;
// WireCloud sends at most 12 KB.
const MAX_IMAGE = 16_000;
const IMAGE = /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const LIMIT_KEYS = ['vaults', 'items', 'members'] as const;

class Malformed extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string {
	if (typeof value !== 'string' || value.length === 0 || value.length > max) {
		throw new Malformed();
	}
	return value;
}

/// Only non-negative integers under `vaults`, `items` and `members`;
/// everything else is ignored.
export function parseLimits(value: unknown): Limits {
	const limits: Limits = {};
	if (!isObject(value)) return limits;
	for (const key of LIMIT_KEYS) {
		// `key` is one of the three constants above.
		// eslint-disable-next-line security/detect-object-injection
		const limit = value[key];
		if (Number.isSafeInteger(limit) && (limit as number) >= 0) {
			// eslint-disable-next-line security/detect-object-injection
			limits[key] = limit as number;
		}
	}
	return limits;
}

/// Absent: no plan. Present, it must have a key.
function plan(value: unknown): Plan | null {
	if (value === undefined || value === null) return null;
	if (!isObject(value)) throw new Malformed();
	return { key: text(value.key, MAX_KEY), limits: parseLimits(value.limits) };
}

/// The account's own picture; a missing or unusable one is none, never a
/// refused sign-in.
function accountImage(images: unknown): string | null {
	const image = isObject(images) ? images.account : undefined;
	return typeof image === 'string' &&
		image.length <= MAX_IMAGE &&
		IMAGE.test(image)
		? image
		: null;
}

/// Reads the `wc` claim. An unknown version or shape gives `null` (no
/// access): WireCloud always issues this shape. Unknown additional fields are
/// ignored, so that the contract can grow without raising the version.
export function parseContract(value: unknown): Contract | null {
	try {
		return read(value);
	} catch (error) {
		if (error instanceof Malformed) return null;
		throw error;
	}
}

function read(value: unknown): Contract {
	if (!isObject(value) || value.ver !== CONTRACT_VERSION) {
		throw new Malformed();
	}
	const empty = {
		memberships: [],
		unknownRoles: [],
		privateAccess: false,
		privatePlan: null,
		teamsTruncated: false,
		image: null,
	};
	if (value.error !== undefined) {
		return { ...empty, error: text(value.error, MAX_KEY) };
	}
	if (
		!Array.isArray(value.memberships) ||
		value.memberships.length > MAX_MEMBERSHIPS
	) {
		throw new Malformed();
	}

	const companies = new Set<string>();
	const memberships: ContractMembership[] = [];
	const unknownRoles: string[] = [];
	let teamsTotal = 0;
	for (const raw of value.memberships as unknown[]) {
		if (!isObject(raw) || !Array.isArray(raw.teams)) throw new Malformed();
		const company = text(raw.company, MAX_ID);
		// A company may appear only once: otherwise it would be unclear which
		// role applies.
		if (companies.has(company)) throw new Malformed();
		companies.add(company);
		teamsTotal += raw.teams.length;
		if (teamsTotal > MAX_TEAMS_TOTAL) throw new Malformed();
		const membership = {
			company,
			name: text(raw.name, MAX_NAME),
			teams: raw.teams.map((team: unknown) => {
				if (!isObject(team)) throw new Malformed();
				return {
					id: text(team.id, MAX_ID),
					name: text(team.name, MAX_NAME),
				};
			}),
			plan: plan(raw.plan),
		};
		const role = text(raw.tool_role, MAX_KEY);
		if (!(ROLE_KEYS as readonly string[]).includes(role)) {
			unknownRoles.push(company);
			continue;
		}
		memberships.push({ ...membership, toolRole: role as RoleKey });
	}

	return {
		memberships,
		unknownRoles,
		privateAccess: value.private_access === true,
		privatePlan: plan(value.private_plan),
		teamsTruncated: value.teams_truncated === true,
		image: accountImage(value.images),
		error: null,
	};
}
