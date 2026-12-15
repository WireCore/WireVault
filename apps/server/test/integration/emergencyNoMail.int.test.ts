import { beforeEach, expect, test } from 'vitest';
import { account, api, resetDatabase } from '../helpers/org';

/// Without SMTP the owner would never hear of a request during the wait:
/// emergency access cannot be set up at all.

beforeEach(async () => {
	await resetDatabase();
});

test('without SMTP an invitation is refused', async () => {
	const owner = await account('owner');
	const response = await api('POST', '/api/v1/emergency/contacts', owner, {
		email: 'trusted@example.com',
		kind: 'view',
		waitDays: 7,
	});
	expect([
		response.statusCode,
		response.json<{ code: string }>().code,
	]).toEqual([409, 'EM-MAIL']);
});
