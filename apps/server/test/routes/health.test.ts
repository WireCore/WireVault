import { expect, test } from 'vitest';
import { call } from '../helpers/app';

test('GET /health answers 200 with status ok', async () => {
	const response = await call('GET', '/health');
	expect(response.statusCode).toBe(200);
	expect(response.json()).toEqual({ status: 'ok' });
});

test('unknown API route answers 404', async () => {
	const response = await call('GET', '/api/v1/nope');
	expect(response.statusCode).toBe(404);
});
