import { afterEach, expect, test, vi } from 'vitest';
import {
	checkTarget,
	errorClass,
	isPublicAddress,
	TargetError,
} from '../../src/lib/webhookTarget';

afterEach(() => vi.unstubAllEnvs());

test.each([
	'127.0.0.1',
	'127.8.9.10',
	'10.1.2.3',
	'172.16.0.1',
	'172.31.255.255',
	'192.168.1.1',
	'169.254.169.254',
	'100.64.0.1',
	'0.0.0.0',
	'224.0.0.1',
	'255.255.255.255',
	'192.0.2.1',
	'198.18.0.1',
	'::',
	'::1',
	'fe80::1',
	'fc00::1',
	'fd12:3456::1',
	'ff02::1',
	'::ffff:127.0.0.1',
	'::ffff:7f00:1',
	'::ffff:8.8.8.8',
	'64:ff9b::a00:1',
	'2002:a00:1::1',
	'2001::1',
	'2001:db8::1',
	'not an address',
])('%s is not public', (address) => {
	expect(isPublicAddress(address)).toBe(false);
});

test.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '2a00:1450:4001::1'])(
	'%s is public',
	(address) => {
		expect(isPublicAddress(address)).toBe(true);
	}
);

const refused = async (url: string) => {
	const error = await checkTarget(url).catch((e: unknown) => e);
	expect(error).toBeInstanceOf(TargetError);
	return (error as TargetError).code;
};

test('only https URLs without credentials', async () => {
	expect(await refused('http://8.8.8.8/hook')).toBe('url');
	expect(await refused('ftp://8.8.8.8/hook')).toBe('url');
	expect(await refused('https://user:pw@8.8.8.8/hook')).toBe('url');
	expect(await refused('not a url')).toBe('url');
});

test('private and loopback targets are refused, also in other spellings', async () => {
	for (const url of [
		'https://127.0.0.1/',
		'https://10.0.0.1/',
		'https://[::1]/',
		'https://[fe80::1]/',
		'https://[::ffff:127.0.0.1]/',
		'https://2130706433/', // 127.0.0.1 as one number
		'https://0x7f.1/',
		'https://169.254.169.254/latest/meta-data',
	]) {
		expect(await refused(url)).toBe('private');
	}
});

test('a host name is checked after the lookup', async () => {
	// `localhost` resolves to the loopback address.
	expect(await refused('https://localhost/hook')).toBe('private');
});

test('WEBHOOK_ALLOW_PRIVATE=1 allows private targets, never plain http', async () => {
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	const target = await checkTarget('https://127.0.0.1:8443/hook');
	expect(target).toMatchObject({ address: '127.0.0.1', family: 4 });
	expect(target.url.port).toBe('8443');
	expect(await refused('http://127.0.0.1/')).toBe('url');
});

test('a public IP literal passes without a lookup', async () => {
	expect(await checkTarget('https://8.8.8.8/x')).toMatchObject({
		address: '8.8.8.8',
		family: 4,
	});
});

test('errorClass keeps codes only, never messages', () => {
	expect(errorClass(new TargetError('private'))).toBe('private');
	expect(
		errorClass(
			Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), {
				code: 'ECONNREFUSED',
			})
		)
	).toBe('ECONNREFUSED');
	expect(
		errorClass(Object.assign(new Error('aborted'), { name: 'AbortError' }))
	).toBe('timeout');
	expect(errorClass(new Error('something with 10.0.0.1'))).toBe('network');
});

test('WEBHOOK_ALLOW_PRIVATE=1 never opens link-local or 0/8, also not carried in IPv6', async () => {
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	for (const url of [
		'https://169.254.169.254/',
		'https://0.0.0.0/',
		'https://[::ffff:169.254.169.254]/',
		'https://[fe80::1]/',
		'https://[64:ff9b::a9fe:a9fe]/',
		'https://[64:ff9b:1::a9fe:a9fe]/',
		'https://[2002:a9fe:a9fe::1]/',
		'https://[2002:0:1::1]/',
		'https://[::a9fe:a9fe]/',
		'https://[::]/',
		'https://[::0.1.2.3]/',
	]) {
		expect(await refused(url), url).toBe('private');
	}
	for (const url of [
		'https://[::1]/',
		'https://127.0.0.1/',
		'https://10.0.0.1/',
		'https://[fd00::1]/',
	]) {
		await expect(checkTarget(url), url).resolves.toBeDefined();
	}
});
