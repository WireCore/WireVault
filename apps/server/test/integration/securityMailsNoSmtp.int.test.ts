import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { noteProofFailure } from '../../src/services/SecurityMailService';
import { account, api, resetDatabase } from '../helpers/org';

/// Without SMTP a security mail is skipped, never an error.

beforeEach(resetDatabase);

test('the export report and the failed proofs work without a mail server', async () => {
	const alice = await account('alice');
	expect((await api('POST', '/api/v1/audit/export', alice)).statusCode).toBe(
		204
	);
	for (let i = 0; i < 5; i++) await noteProofFailure(alice.id);
	expect(await prisma.securityMailState.count()).toBe(0);
});
