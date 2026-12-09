import { expect, test } from 'vitest';
import { passkeyOptions } from '../../src/lib/passkey';

test('origin is the bare origin and rp id the host, whatever the shape of PUBLIC_URL', () => {
	for (const url of [
		'https://vault.example.com',
		'https://vault.example.com/',
		'https://vault.example.com/app/',
	]) {
		expect(passkeyOptions(url)).toMatchObject({
			rpID: 'vault.example.com',
			origin: 'https://vault.example.com',
			authenticatorSelection: { userVerification: 'required' },
		});
	}
});
