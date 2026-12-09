import { expect, test, vi } from 'vitest';
import { createMyKeys, getMyKeys } from './keysApi';

const json = (body: unknown, status = 200) =>
	Promise.resolve(new Response(JSON.stringify(body), { status }));

test('getMyKeys decodes base64 and maps 404 to null', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			json({
				keyId: 1,
				algorithm: 'x25519',
				publicKey: 'AQID',
				wraps: [
					{
						id: 'w',
						type: 'password',
						label: null,
						kdfSalt: 'BAUG',
						kdfParams: { m: 1, t: 2, p: 3 },
						envelope: 'e',
						usedAt: null,
					},
				],
			})
		)
	);
	const keys = await getMyKeys();
	expect(keys?.publicKey).toEqual(new Uint8Array([1, 2, 3]));
	expect(keys?.wraps[0].kdfSalt).toEqual(new Uint8Array([4, 5, 6]));
	vi.stubGlobal(
		'fetch',
		vi.fn(() => json({ code: 'K-NF' }, 404))
	);
	expect(await getMyKeys()).toBeNull();
});

test('createMyKeys sends base64 and throws the error code', async () => {
	const fetchMock = vi.fn(() => json({ code: 'K-EX' }, 409));
	vi.stubGlobal('fetch', fetchMock);
	const w = {
		kdfSalt: new Uint8Array([4, 5, 6]),
		kdfParams: { m: 1, t: 2, p: 3 },
		envelope: 'e',
	};
	await expect(
		createMyKeys({
			publicKey: new Uint8Array([1, 2, 3]),
			password: w,
			recovery: [{ ...w, label: 'L' }],
		})
	).rejects.toMatchObject({ code: 'K-EX', status: 409 });
	const body = JSON.parse(
		(fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
			.body as string
	) as {
		publicKey: string;
		password: { kdfSalt: string };
		recovery: { label: string }[];
	};
	expect(body.publicKey).toBe('AQID');
	expect(body.password.kdfSalt).toBe('BAUG');
	expect(body.recovery[0].label).toBe('L');
});
