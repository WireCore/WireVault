// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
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
	// Sent at submit or when leaving; before (300 ms after the last typing
	// or a fill); withdrawn (null: the page changed what was sent).
	const sent: Submitted[] = [];
	const early: Submitted[] = [];
	const withdrawn: boolean[] = [];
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
	const mark = watchSubmit(
		doc,
		() => forms,
		(s, final) => {
			if (!s) withdrawn.push(final);
			else (final ? sent : early).push(s);
		}
	);
	const type = (id: string, value: string) => {
		$(id).value = value;
		input({ isTrusted: true, composedPath: () => [$(id)] });
	};
	return { $, sent, early, withdrawn, type, mark };
}

// The capture before sending waits for the typing to pause.
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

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

test('a registration and a change form give their new password, never the current one; empty passwords give nothing', () => {
	const { $, sent, type } = page();
	$('register').dispatchEvent(new Event('submit'));
	$('change').dispatchEvent(new Event('submit'));
	expect(sent).toEqual([]);
	type('email', 'bob@shop.test');
	type('new', 'Fresh-2');
	$('register').dispatchEvent(new Event('submit'));
	type('current', 'Old-1');
	type('next', 'Next-3');
	$('change').dispatchEvent(new Event('submit'));
	expect(sent).toEqual([
		{ kind: 'register', user: 'bob@shop.test', password: 'Fresh-2' },
		{ kind: 'change', user: '', password: 'Next-3' },
	]);
});

test('a password the extension filled is sent as generated, for the background to compare', () => {
	const { $, sent, type, mark } = page();
	$('new').value = 'Gen-1';
	mark($('new'));
	$('register').dispatchEvent(new Event('submit'));
	// The page changed it after the fill: still only a claim, which the
	// background refuses (it compares with what it generated).
	$('new').value = 'Page-2';
	$('register').dispatchEvent(new Event('submit'));
	// The user typed over it: typed.
	type('new', 'Typed-3');
	$('register').dispatchEvent(new Event('submit'));
	// Unmarked fields set by a script: nothing.
	$('next').value = 'Script-4';
	$('change').dispatchEvent(new Event('submit'));
	expect(sent).toEqual([
		{ kind: 'register', user: '', password: 'Gen-1', generated: true },
		{ kind: 'register', user: '', password: 'Page-2', generated: true },
		{ kind: 'register', user: '', password: 'Typed-3' },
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

test('the capture goes out 300 ms after the last typing, before the form is sent, and again when it is', () => {
	const { $, sent, early, type } = page();
	type('user', 'ann@bank.test');
	type('pass', 'Secret');
	vi.advanceTimersByTime(200);
	type('pass', 'Secret-1');
	vi.advanceTimersByTime(299);
	expect(early).toEqual([]);
	vi.advanceTimersByTime(1);
	const found = {
		kind: 'login',
		user: 'ann@bank.test',
		password: 'Secret-1',
	};
	expect(early).toEqual([found]);
	$('login').dispatchEvent(new Event('submit'));
	expect(sent).toEqual([found]);
});

test('right after a generator fill too, without typing', () => {
	const { $, early, mark } = page();
	$('new').value = 'Gen-1';
	mark($('new'));
	vi.advanceTimersByTime(300);
	expect(early).toEqual([
		{ kind: 'register', user: '', password: 'Gen-1', generated: true },
	]);
});

test('a typed password the page changed after it went out is withdrawn, not kept', () => {
	const { $, sent, early, withdrawn, type } = page();
	type('pass', 'Typed-1');
	vi.advanceTimersByTime(300);
	expect(early).toHaveLength(1);
	$('pass').value = 'Page-2';
	$('login').dispatchEvent(new Event('submit'));
	expect(sent).toEqual([]);
	expect(withdrawn).toEqual([true]);
	// Once: nothing more to withdraw.
	$('login').dispatchEvent(new Event('submit'));
	expect(withdrawn).toEqual([true]);
});
