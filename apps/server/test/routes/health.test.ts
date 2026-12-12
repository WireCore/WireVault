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

test('a body of a type no parser takes is 415 V-IP, not 500', async () => {
	const response = await call('POST', '/api/v1/service/session', {
		payload: 'token=x',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
	});
	expect([response.statusCode, response.json()]).toEqual([
		415,
		{ code: 'V-IP' },
	]);
});
