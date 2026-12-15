import { expect, test } from 'vitest';
import { proofKey } from '../../src/routes/publicSend.route';

const key = (ip: string, id = 'send') => proofKey({ ip, params: { id } });

test('the proof limit counts IPv6 addresses by their /64 and per Send', () => {
	expect(key('2001:db8:1:2:3:4:5:6')).toBe(key('2001:db8:1:2:ffff::1'));
	expect(key('2001:db8:1:2::1')).not.toBe(key('2001:db8:1:3::1'));
	expect(key('2001:db8:1:2::1', 'a')).not.toBe(key('2001:db8:1:2::1', 'b'));
	expect(key('10.0.0.1')).toBe('10.0.0.1|send');
	expect(key('::ffff:10.0.0.1')).toBe('10.0.0.1|send');
	expect(key('10.0.0.1')).not.toBe(key('10.0.0.2'));
});
