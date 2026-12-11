import { errors, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import { TokenError } from './errors';

/// Verification of the admin tokens WireCloud uses to call the tool's admin API
/// (VERTRAG.md 7): `typ: wc-admin`, `aud` = this instance, `scope` names the
/// permission, lifetime at most 5 minutes. Same keys as for the user tokens,
/// but never interchangeable: the `typ` separates the two kinds, in both
/// directions.

// `KeySource`, `VerifierOptions` and `mapError` live in WireTerm's verify.ts,
// which WireVault does not take over yet (user tool tokens).

/// Where the keys come from. `JwksCache` is the implementation; a test passes
/// its own.
export type KeySource = {
	getKey: JWTVerifyGetKey;
};

export type VerifierOptions = {
	/// The issuer this tool expects (`iss`).
	issuer: string;
	/// The identifier of this tool instance (`aud`).
	audience: string;
	keys: KeySource;
	/// Tolerance for `exp` and `iat`.
	clockSkewSeconds?: number;
	/// The module rejects a lifetime longer than this, even if the signature
	/// is valid: WireCloud does not issue tokens that long.
	maxLifetimeSeconds?: number;
	now?: () => Date;
};

export function mapError(error: unknown): TokenError {
	if (error instanceof TokenError) return error;
	if (error instanceof errors.JWSSignatureVerificationFailed) {
		return new TokenError('invalid_signature');
	}
	if (error instanceof errors.JWKSNoMatchingKey) {
		return new TokenError('unknown_key');
	}
	if (error instanceof errors.JWTExpired) return new TokenError('expired');
	if (error instanceof errors.JWTClaimValidationFailed) {
		switch (error.claim) {
			case 'iss':
				return new TokenError('invalid_issuer');
			case 'aud':
				return new TokenError('invalid_audience');
			case 'nbf':
				return new TokenError('not_yet_valid');
			default:
				return new TokenError('malformed');
		}
	}
	// Everything else (wrong structure, disallowed algorithm, ...).
	return new TokenError('malformed');
}

export type AdminClaims = {
	issuer: string;
	audience: string;
	tokenId: string;
	issuedAt: number;
	expiresAt: number;
	scopes: string[];
};

const MAX_TOKEN_LENGTH = 4096;

export function createAdminVerifier(options: VerifierOptions) {
	const skew = options.clockSkewSeconds ?? 60;
	const maxLifetime = options.maxLifetimeSeconds ?? 300;
	const now = options.now ?? (() => new Date());

	return {
		async verify(token: string): Promise<AdminClaims> {
			if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) {
				throw new TokenError('malformed');
			}
			let payload;
			try {
				({ payload } = await jwtVerify(token, options.keys.getKey, {
					issuer: options.issuer,
					audience: options.audience,
					algorithms: ['EdDSA'],
					typ: 'wc-admin',
					clockTolerance: skew,
					currentDate: now(),
				}));
			} catch (error) {
				throw mapError(error);
			}

			const { iat, exp, jti, scope } = payload;
			if (
				typeof iat !== 'number' ||
				typeof exp !== 'number' ||
				typeof jti !== 'string' ||
				jti.length === 0 ||
				typeof scope !== 'string'
			) {
				throw new TokenError('malformed');
			}
			if (iat > Math.floor(now().getTime() / 1000) + skew) {
				throw new TokenError('not_yet_valid');
			}
			if (exp - iat > maxLifetime) throw new TokenError('malformed');

			return {
				issuer: options.issuer,
				audience: options.audience,
				tokenId: jti,
				issuedAt: iat,
				expiresAt: exp,
				scopes: scope.split(' ').filter(Boolean),
			};
		},
	};
}
