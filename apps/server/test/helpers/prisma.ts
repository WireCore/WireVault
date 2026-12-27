import { vi } from 'vitest';

const model = () => ({
	findMany: vi.fn(),
	findUnique: vi.fn(),
	findFirst: vi.fn(),
	count: vi.fn(),
	create: vi.fn(),
	createMany: vi.fn(),
	update: vi.fn(),
	updateMany: vi.fn(),
	upsert: vi.fn(),
	delete: vi.fn(),
	deleteMany: vi.fn(),
});

const prismaMock = {
	instanceSetting: model(),
	user: model(),
	passkey: model(),
	twoFactor: model(),
	session: model(),
	serviceToken: model(),
	userKeys: model(),
	userKeyWrap: model(),
	inactiveUserKey: model(),
	keyChallenge: model(),
	sessionKeyProof: model(),
	instanceInvite: model(),
	vault: model(),
	vaultGrant: model(),
	item: model(),
	itemHistory: model(),
	folder: model(),
	itemUserMeta: model(),
	itemOrgMeta: model(),
	itemGrant: model(),
	invitation: model(),
	member: model(),
	membershipRewrap: model(),
	auditEvent: model(),
	keyRequest: model(),
	team: model(),
	teamKey: model(),
	teamKeyGrant: model(),
	orgKeyGrant: model(),
	membershipKey: model(),
	$queryRaw: vi.fn(),
	$executeRaw: vi.fn(),

	// Both forms the code uses: with a callback (interactive) and with a list
	// of promises.
	$transaction: vi.fn(async (argument: unknown) => {
		if (typeof argument === 'function') {
			return (argument as (tx: unknown) => unknown)(prismaMock);
		}
		return Promise.all(argument as Promise<unknown>[]);
	}),
};

/// The private grant `requireAccess` finds for the caller, or none with null.
export function grantAs(grant: object | null) {
	prismaMock.member.findMany.mockResolvedValue([]);
	prismaMock.vaultGrant.findMany.mockResolvedValue(
		grant
			? [
					{
						granteeType: 'user',
						keyVersion: 1,
						envelope: 'e',
						vault: {
							ownerOrgId: null,
							keyVersion: 1,
							rotatingTo: null,
						},
						...grant,
					},
				]
			: []
	);
}

/// The session's possession proof as `provenKeyId` reads it (one raw
/// statement): of `keyId` while `activeKeyId` is the active key (null: no
/// keys), or none with null. Every other raw query answers `rest`.
export function proofAs(
	keyId: number | null,
	rest?: unknown,
	activeKeyId: number | null = null
) {
	prismaMock.$queryRaw.mockImplementation(
		async (sql: TemplateStringsArray) =>
			sql.join('').includes('SessionKeyProof')
				? keyId === null
					? []
					: [{ keyId, activeKeyId }]
				: rest
	);
}

export default prismaMock;
export { prismaMock };
