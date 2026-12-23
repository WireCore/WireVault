import { expect, test } from 'vitest';
import { readLink } from './links';

test("the web app's redirect is read with its code and state", () => {
	expect(readLink('wirevault://connect?code=C&state=S')).toEqual({
		kind: 'redirect',
		code: 'C',
		state: 'S',
	});
	expect(readLink('wirevault://connect/?state=S&code=C')).toMatchObject({
		kind: 'redirect',
	});
});

test('anything else on the connect route is dropped, in every spelling', () => {
	for (const link of [
		'wirevault://connect/?server=https://evil.example',
		'wirevault:///connect?server=https://evil.example',
		'/connect?server=https://evil.example',
		'wirevault://connect?code=C&state=S&server=https://evil.example',
		'wirevault://connect?code=C',
		'wirevault://connect',
	])
		expect(readLink(link)).toEqual({ kind: 'connect' });
});

test('other routes pass on', () => {
	expect(readLink('wirevault://vault')).toEqual({ kind: 'other' });
	expect(readLink('/settings')).toEqual({ kind: 'other' });
	expect(readLink('wirevault://connector?code=C&state=S')).toEqual({
		kind: 'other',
	});
});
