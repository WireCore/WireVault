import { expect, test, vi } from 'vitest';
import { getProvisioner } from './orgApi';

const reply = (body: unknown, status: number) =>
	vi.fn(() =>
		Promise.resolve(new Response(JSON.stringify(body), { status }))
	);

test('getProvisioner maps 404 PV-NF to null and rethrows other errors', async () => {
	vi.stubGlobal('fetch', reply({ code: 'PV-NF' }, 404));
	expect(await getProvisioner('o1')).toBeNull();
	vi.stubGlobal('fetch', reply({ code: 'K-PR' }, 403));
	await expect(getProvisioner('o1')).rejects.toMatchObject({
		code: 'K-PR',
	});
});
