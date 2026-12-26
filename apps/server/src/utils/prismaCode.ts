import type { Prisma } from '../generated/prisma/client';

/// Prisma's code of `error`; a deadlock in a raw statement (P2010 with the
/// adapter's `TransactionWriteConflict`, such as the seat count or the
/// storage charge) counts as P2034, as one in a model query does.
export function prismaCode(error: Prisma.PrismaClientKnownRequestError) {
	const cause = (
		error.meta?.driverAdapterError as
			{ cause?: { kind?: string } } | undefined
	)?.cause;
	return error.code === 'P2010' && cause?.kind === 'TransactionWriteConflict'
		? 'P2034'
		: error.code;
}
