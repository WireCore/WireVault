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
	keyChallenge: model(),
	sessionKeyProof: model(),
	instanceInvite: model(),
	vault: model(),
	vaultGrant: model(),
	item: model(),
	itemHistory: model(),
	folder: model(),
	itemUserMeta: model(),
	invitation: model(),
	member: model(),
	auditEvent: model(),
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

export default prismaMock;
export { prismaMock };
