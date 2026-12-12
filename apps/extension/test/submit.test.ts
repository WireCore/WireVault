// @vitest-environment jsdom
import { expect, test } from 'vitest';
import type { DetectedForm } from '../utils/forms/detect';
import { watchSubmit, type Submitted } from '../utils/forms/submit';

// The page's forms as detect.ts found them (jsdom draws nothing, so the
// visibility check is left out here).
function page() {
	document.body.innerHTML = `
		<form id="login">
			<input id="user" /><input id="pass" type="password" />
			<button type="button" id="eye">Show</button>
			<button id="go">Sign in</button>
		</form>
		<form id="register">
			<input id="email" /><input id="new" type="password" />
			<input id="repeat" type="password" />
		</form>
		<form id="change">
			<input id="current" type="password" /><input id="next" type="password" />
		</form>
		<button id="elsewhere">Menu</button>`;
	const $ = (id: string) => document.getElementById(id) as HTMLInputElement;
	const forms: DetectedForm[] = [
		{ kind: 'login', username: $('user'), password: $('pass') },
		{ kind: 'register', username: $('email'), newPassword: $('new') },
		{ kind: 'change', password: $('current'), newPassword: $('next') },
	];
	const sent: Submitted[] = [];
	// jsdom has no trusted events: the watcher's input listener is kept and
	// called as the browser would for the user's typing.
	let input: (event: object) => void = () => {};
	const doc = new Proxy(document, {
		get(target, key) {
			if (key === 'addEventListener')
				return (
					type: string,
					listener: () => void,
					capture: boolean
				) => {
					if (type === 'input') input = listener;
					target.addEventListener(type, listener, capture);
				};
			const value = Reflect.get(target, key, target) as unknown;
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
	watchSubmit(
		doc,
		() => forms,
		(s) => sent.push(s)
	);
	const type = (id: string, value: string) => {
		$(id).value = value;
		input({ isTrusted: true, composedPath: () => [$(id)] });
	};
	return { $, sent, type };
}

test('a submitted sign-in form gives its user name and password', () => {
	const { $, sent, type } = page();
	type('user', ' ann@bank.test ');
	type('pass', 'Secret-1');
	$('login').dispatchEvent(new Event('submit', { cancelable: true }));
	expect(sent).toEqual([
		{ kind: 'login', user: 'ann@bank.test', password: 'Secret-1' },
	]);
});

test('a click on a button of the form counts, one elsewhere does not', () => {
	const { $, sent, type } = page();
	type('user', 'ann@bank.test');
	type('pass', 'Secret-1');
	$('elsewhere').click();
	expect(sent).toEqual([]);
	$('eye').click();
	expect(sent).toEqual([
		{ kind: 'login', user: 'ann@bank.test', password: 'Secret-1' },
	]);
});

test('a registration gives its new password; a change form and empty passwords give nothing', () => {
	const { $, sent, type } = page();
	$('register').dispatchEvent(new Event('submit'));
	type('current', 'old');
	type('next', 'new');
	$('change').dispatchEvent(new Event('submit'));
	expect(sent).toEqual([]);
	type('email', 'bob@shop.test');
	type('new', 'Fresh-2');
	$('register').dispatchEvent(new Event('submit'));
	expect(sent).toEqual([
		{ kind: 'register', user: 'bob@shop.test', password: 'Fresh-2' },
	]);
});

test('leaving the page after typing gives what the forms hold', () => {
	const { sent, type } = page();
	type('user', 'ann@bank.test');
	type('pass', 'Secret-1');
	dispatchEvent(new Event('pagehide'));
	expect(sent).toEqual([
		{ kind: 'login', user: 'ann@bank.test', password: 'Secret-1' },
	]);
});

test('values a page script set give nothing, however the form is sent', () => {
	const { $, sent, type } = page();
	for (const [id, value] of [
		['user', 'ann@bank.test'],
		['pass', 'Guess-1'],
	]) {
		$(id).value = value;
		$(id).dispatchEvent(new Event('input', { bubbles: true }));
	}
	$('login').dispatchEvent(new Event('submit'));
	$('go').click();
	dispatchEvent(new Event('pagehide'));
	expect(sent).toEqual([]);
	// Typed, then changed by the script: still nothing.
	type('pass', 'Typed-1');
	$('pass').value = 'Guess-2';
	$('login').dispatchEvent(new Event('submit'));
	expect(sent).toEqual([]);
});
