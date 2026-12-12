// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { setValue } from '../utils/forms/fill';

test('a value goes in through the native setter with input and change events, as typing would', () => {
	document.body.innerHTML = '<form><input id="user" /></form>';
	const input = document.querySelector('input') as HTMLInputElement;
	// A framework (React) watches the value on the element itself and only
	// sees a change it did not make.
	const native = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		'value'
	)!;
	let tracked = '';
	Object.defineProperty(input, 'value', {
		configurable: true,
		get() {
			return native.get!.call(this) as string;
		},
		set(value: string) {
			tracked = value;
			native.set!.call(this, value);
		},
	});
	const seen: string[] = [];
	for (const type of ['input', 'change'])
		document.addEventListener(type, (e) =>
			seen.push(`${e.type}:${(e.target as HTMLInputElement).value}`)
		);
	setValue(input, 'ann@bank.test');
	expect(input.value).toBe('ann@bank.test');
	expect(tracked).toBe('');
	// Both bubble up to the page's listeners.
	expect(seen).toEqual(['input:ann@bank.test', 'change:ann@bank.test']);
});
