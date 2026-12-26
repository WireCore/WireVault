import type { Prisma } from '../../src/generated/prisma/client';

/// Resolves once another connection to this database runs a statement that
/// contains `pattern` (`LIKE`, `%` matches the parameters): in a test that
/// holds the lock it takes, it waits on that lock now. Asked on `tx`, the
/// lock holder's own connection. Fails after `ms`.
export async function waitForStatement(
	tx: Prisma.TransactionClient,
	pattern: string,
	ms = 10_000
) {
	const deadline = Date.now() + ms;
	for (;;) {
		const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`
			SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST
			WHERE ID <> CONNECTION_ID() AND DB = DATABASE()
			AND INFO LIKE ${`%${pattern}%`}`;
		if (n > 0) return;
		if (Date.now() > deadline) {
			throw new Error(`no statement waits on the lock: ${pattern}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}
