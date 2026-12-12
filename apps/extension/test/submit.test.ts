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
	watchSubmit(
		document,
		() => forms,
		(s) => sent.push(s)
	);
	return { $, sent };
}

test('a submitted sign-in form gives its user name and password', () => {
	const { $, sent } = page();
	$('user').value = ' ann@bank.test ';
	$('pass').value = 'Secret-1';
	$('login').dispatchEvent(new Event('submit', { cancelable: true }));
	expect(sent).toEqual([
		{ kind: 'login', user: 'ann@bank.test', password: 'Secret-1' },
	]);
});

test('a click on a button of the form counts, one elsewhere does not', () => {
	const { $, sent } = page();
	$('user').value = 'ann@bank.test';
	$('pass').value = 'Secret-1';
	$('elsewhere').click();
	expect(sent).toEqual([]);
	$('eye').click();
	expect(sent).toEqual([
		{ kind: 'login', user: 'ann@bank.test', password: 'Secret-1' },
	]);
});

test('a registration gives its new password; a change form and empty passwords give nothing', () => {
	const { $, sent } = page();
	$('register').dispatchEvent(new Event('submit'));
	$('current').value = 'old';
	$('next').value = 'new';
	$('change').dispatchEvent(new Event('submit'));
	expect(sent).toEqual([]);
	$('email').value = 'bob@shop.test';
	$('new').value = 'Fresh-2';
	$('register').dispatchEvent(new Event('submit'));
	expect(sent).toEqual([
		{ kind: 'register', user: 'bob@shop.test', password: 'Fresh-2' },
	]);
});

test('leaving the page after typing gives what the forms hold', () => {
	const { $, sent } = page();
	$('user').value = 'ann@bank.test';
	$('pass').value = 'Secret-1';
	dispatchEvent(new Event('pagehide'));
	expect(sent).toEqual([
		{ kind: 'login', user: 'ann@bank.test', password: 'Secret-1' },
	]);
});
