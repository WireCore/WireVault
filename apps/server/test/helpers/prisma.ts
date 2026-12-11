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
	invitation: model(),
	member: model(),
	auditEvent: model(),
	keyRequest: model(),
	team: model(),
	teamKey: model(),
	$queryRaw: vi.fn(),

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

export default prismaMock;
export { prismaMock };
