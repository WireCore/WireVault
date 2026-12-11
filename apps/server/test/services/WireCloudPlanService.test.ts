import { expect, test } from 'vitest';
import {
	assertLimit,
	assertWritable,
} from '../../src/services/WireCloudPlanService';

// `local` mode (the default here): the checks touch no database at all.
const noDatabase = new Proxy(
	{},
	{
		get(_, name) {
			throw new Error(`database access: ${String(name)}`);
		},
	}
) as Parameters<typeof assertWritable>[0];

test('local mode: assertWritable and assertLimit are no-ops without database access', async () => {
	await expect(
		assertWritable(noDatabase, { orgId: 'o' })
	).resolves.toBeUndefined();
	await expect(
		assertWritable(noDatabase, { userId: 'u' })
	).resolves.toBeUndefined();
	await expect(
		assertLimit(noDatabase, { orgId: 'o' }, 'items', 100)
	).resolves.toBeUndefined();
	await expect(
		assertLimit(noDatabase, { userId: 'u' }, 'vaults', 1)
	).resolves.toBeUndefined();
});
