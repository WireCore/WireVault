import type { FastifyRequest } from 'fastify';
import { expect, test } from 'vitest';
import { assertUploadLength } from '../../src/lib/storage';

const request = (length?: string) =>
	({
		headers: length === undefined ? {} : { 'content-length': length },
	}) as FastifyRequest;

test('the declared length up to the limit is returned as maxBytes for put', () => {
	expect(assertUploadLength(request('0'), 10)).toBe(0);
	expect(assertUploadLength(request('10'), 10)).toBe(10);
});

test('above the limit: 413 SN-SIZE before the body is read', () => {
	expect(() => assertUploadLength(request('11'), 10)).toThrow(
		expect.objectContaining({ status: 413, code: 'SN-SIZE' })
	);
	expect(() =>
		assertUploadLength(request('999999999999999'), 100 * 1024 * 1024)
	).toThrow(expect.objectContaining({ status: 413 }));
});

test('no usable Content-Length (chunked, negative, junk): 411 V-IP', () => {
	for (const length of [
		undefined,
		'',
		'-1',
		'1.5',
		'1e3',
		'x',
		'9'.repeat(16),
	]) {
		expect(() => assertUploadLength(request(length), 10), length).toThrow(
			expect.objectContaining({ status: 411, code: 'V-IP' })
		);
	}
});
