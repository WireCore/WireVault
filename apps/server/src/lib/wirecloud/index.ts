/// WireCloud building blocks (VERTRAG.md): admin token verification, the JWKS
/// cache and the `wc` claim of the sign-in.
///
/// This directory is deliberately self-contained: it imports only `jose` and
/// Node built-ins, neither Fastify nor Prisma nor better-auth nor other parts
/// of WireVault. What the server does with the verified data lives in
/// `services/`.
export { TokenError } from './errors';
export type { TokenErrorKind } from './errors';
export { JwksCache } from './jwks';
export type { JwksCacheOptions } from './jwks';
export { createAdminVerifier } from './admin';
export type { AdminClaims, KeySource, VerifierOptions } from './admin';
export {
	CONTRACT_VERSION,
	EVENT_TYPES,
	ROLE_KEYS,
	parseContract,
	parseLimits,
} from './contract';
export type {
	Contract,
	ContractMembership,
	Limits,
	Plan,
	RoleKey,
} from './contract';
