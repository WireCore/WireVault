import { expect, test } from 'vitest';
import { fingerprint } from '../../src/services/KeyRequestService';

// crates/core/tests/vectors/org.json: the mail shows what the client shows.
test('fingerprint matches the core vectors', () => {
	expect(
		fingerprint(
			Buffer.from(
				'605a725d2a4adfeeb1a29e17edd621c1b7593ee8cdbc44ac6c4ab6e2f805d23c',
				'hex'
			)
		)
	).toBe('85c0 7fac 409d 22ca 0c7a e526 b03a 3ef7');
	expect(fingerprint(new Uint8Array(32))).toBe(
		'cb12 de46 d3d7 dcd4 4002 b31e 4dd0 a90c'
	);
});
