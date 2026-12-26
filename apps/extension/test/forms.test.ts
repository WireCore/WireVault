// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { detectForms, shadowRoots } from '../utils/forms/detect';
import { fillable } from '../utils/forms/fill';
import { watchPage } from '../utils/forms/watch';

// jsdom has no layout: every element is `data-width`×20 px (100 by default)
// at its `data-left`/`data-top` in a 1024×768 window; the topmost element at
// a point is the last input there, or what `data-cover` names (a clipped
// field's hit test finds what lies under it).
const rect = (el: Element) => {
	const d = (el as HTMLElement).dataset;
	const left = Number(d.left ?? 0);
	const top = Number(d.top ?? 0);
	const width = Number(d.width ?? 100);
	return {
		x: left,
		y: top,
		left,
		top,
		right: left + width,
		bottom: top + 20,
		width,
		height: 20,
	} as DOMRect;
};
beforeAll(() => {
	Element.prototype.getBoundingClientRect = function (this: Element) {
		return rect(this);
	};
	HTMLElement.prototype.checkVisibility = () => true;
	const hit = function (this: Document | ShadowRoot, x: number, y: number) {
		return [...this.querySelectorAll('input')]
			.filter((el) => {
				const r = rect(el);
				return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
			})
			.map((el) =>
				el.dataset.cover
					? document.getElementById(el.dataset.cover)!
					: el
			)
			.reverse();
	};
	Document.prototype.elementsFromPoint = hit;
	ShadowRoot.prototype.elementsFromPoint = hit;
});
afterEach(() => vi.useRealTimers());

const roots = () => [document, ...shadowRoots(document)];
const shapes = () =>
	detectForms(roots()).map((f) => ({
		kind: f.kind,
		username: f.username?.id,
		password: f.password?.id,
		newPassword: f.newPassword?.id,
	}));

test('fillable: only a usable field in the window that is on top at its middle', () => {
	document.body.innerHTML = `
		<input id="ok" data-top="10" />
		<input id="right" data-left="1100" />
		<input id="half" data-left="1000" data-top="40" />
		<input id="below" data-top="900" />
		<input id="clipped" data-top="60" data-cover="cover" />
		<div id="cover"></div>
		<label id="float" for="labelled">Name</label>
		<input id="labelled" data-top="80" data-cover="float" />
		<input id="off" data-top="100" disabled />
		<input id="ro" data-top="120" readonly />`;
	const at = (id: string) =>
		fillable(document.getElementById(id) as HTMLInputElement);
	expect(at('ok')).toBe(true);
	// Far right of the window, below it, clipped away (clip-path: the hit
	// test finds what is under it), disabled, read-only.
	for (const id of ['right', 'below', 'clipped', 'off', 'ro'])
		expect(at(id), id).toBe(false);
	// Partly in the window: its visible part counts.
	expect(at('half')).toBe(true);
	// A floating label over its own field.
	expect(at('labelled')).toBe(true);
	// The extension's own overlay over the field does not count.
	const overlay = document.createElement('wirevault-menu');
	document.body.append(overlay);
	const ok = document.getElementById('ok') as HTMLInputElement;
	ok.dataset.cover = 'own';
	overlay.id = 'own';
	expect(fillable(ok, overlay)).toBe(false);
});

test('inputs without a <form> are grouped by nearness: a sign-in and a registration side by side stay apart', () => {
	document.body.innerHTML = `
		<div id="app">
			<input id="q" type="search" />
			<div class="login">
				<div><input id="user" autocomplete="username" /></div>
				<div><input id="pass" type="password" /></div>
			</div>
			<div class="register">
				<input id="email" type="email" />
				<input id="new" type="password" />
				<input id="repeat" type="password" />
			</div>
		</div>`;
	expect(shapes()).toEqual([
		{ kind: 'login', username: 'user', password: 'pass' },
		{ kind: 'register', username: 'email', newPassword: 'new' },
	]);
	// The user name in a row with another field, the password below: their
	// nearest common container makes them one sign-in.
	document.body.innerHTML = `
		<div class="card">
			<div class="row">
				<input id="tenant" name="company" />
				<input id="user" autocomplete="username" />
			</div>
			<div><input id="pass" type="password" /></div>
		</div>`;
	expect(shapes()).toEqual([
		{ kind: 'login', username: 'user', password: 'pass' },
	]);
	// A lone search or newsletter field elsewhere on the page stays out of
	// a formless sign-in, even when its user name field says nothing.
	for (const lone of [
		'<input id="q" type="search" name="q" />',
		'<input id="news" type="email" name="newsletter" placeholder="Newsletter e-mail" />',
	]) {
		document.body.innerHTML = `
			<header>${lone}</header>
			<main><div class="login">
				<input id="f1" />
				<input id="pass" type="password" />
			</div></main>`;
		expect(shapes(), lone).toEqual([
			{ kind: 'login', username: 'f1', password: 'pass' },
		]);
	}
	// A registration whose confirm-password sits outside the row that reads as
	// a sign-in stays one registration.
	document.body.innerHTML = `
		<div>
			<div class="row">
				<input id="email" type="email" />
				<input id="new" type="password" autocomplete="new-password" />
			</div>
			<input id="repeat" type="password" autocomplete="new-password" />
		</div>`;
	expect(shapes()).toEqual([
		{ kind: 'register', username: 'email', newPassword: 'new' },
	]);
	expect(detectForms(roots())[0].repeat?.id).toBe('repeat');
	// A whole sign-in row with an unrelated password beside it stays apart.
	document.body.innerHTML = `
		<div>
			<div class="row">
				<input id="user" autocomplete="username" />
				<input id="pass" type="password" />
			</div>
			<input id="other" type="password" name="pin" />
		</div>`;
	expect(shapes()).toEqual([
		{ kind: 'login', username: 'user', password: 'pass' },
		{ kind: 'password', username: undefined, password: 'other' },
	]);
	// A change form without a <form> stays one.
	document.body.innerHTML = `
		<div>
			<input id="current" type="password" autocomplete="current-password" />
			<div><input id="next" type="password" autocomplete="new-password" /></div>
			<input id="again" type="password" autocomplete="new-password" />
		</div>`;
	expect(shapes()).toEqual([
		{ kind: 'change', password: 'current', newPassword: 'next' },
	]);
	// A <form> still decides for its own inputs, and the inputs of a page's
	// shadow root are their own group.
	document.body.innerHTML = `
		<form><input id="f-user" name="login" /><div><input id="f-pass" type="password" /></div></form>
		<div id="host"></div>`;
	document.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML =
		'<input id="sh-user" name="login" /><input id="sh-pass" type="password" />';
	expect(shapes()).toEqual([
		{ kind: 'login', username: 'f-user', password: 'f-pass' },
		{ kind: 'login', username: 'sh-user', password: 'sh-pass' },
	]);
});

test('shadow roots: open ones, nested ones; closed ones stay closed', () => {
	document.body.innerHTML = '<div id="a"></div><div id="b"></div>';
	const a = document.getElementById('a')!.attachShadow({ mode: 'open' });
	a.innerHTML = '<span id="inner"></span>';
	const inner = a.getElementById('inner')!.attachShadow({ mode: 'open' });
	document.getElementById('b')!.attachShadow({ mode: 'closed' });
	expect(shadowRoots(document)).toEqual([a, inner]);
});

test('a page that never stops changing is still scanned, at the latest 1 s after the first change', async () => {
	vi.useFakeTimers();
	document.body.innerHTML = '<div id="ticker"></div>';
	const scans: number[] = [];
	const start = Date.now();
	watchPage(document, () => scans.push(Date.now() - start));
	const ticker = document.getElementById('ticker')!;
	for (let i = 0; i < 30; i++) {
		ticker.textContent = String(i);
		await vi.advanceTimersByTimeAsync(100);
	}
	expect(scans.length).toBeGreaterThanOrEqual(2);
	expect(scans[0]).toBeLessThanOrEqual(1100);
	// A single change: 300 ms later.
	scans.length = 0;
	await vi.advanceTimersByTimeAsync(2000);
	scans.length = 0;
	const quiet = Date.now();
	ticker.textContent = 'x';
	await vi.advanceTimersByTimeAsync(299);
	expect(scans).toEqual([]);
	await vi.advanceTimersByTimeAsync(1);
	expect(scans).toEqual([quiet + 300 - start]);
});

test('focus moving between two unknown fields rescans once per field until the page changes', async () => {
	vi.useFakeTimers();
	document.body.innerHTML =
		'<input id="q" type="search" /><input id="news" type="email" />';
	const [q, news] = ['q', 'news'].map((id) => document.getElementById(id)!);
	let scans = 0;
	const rescan = watchPage(document, () => scans++);
	rescan();
	for (const field of [q, news, q, news, q]) rescan(field);
	expect(scans).toBe(3);
	document.body.append(document.createElement('div'));
	await vi.advanceTimersByTimeAsync(300);
	expect(scans).toBe(4);
	for (const field of [news, q, news]) rescan(field);
	expect(scans).toBe(6);
	// A change not scanned yet: the focus looks again right away.
	document.body.append(document.createElement('div'));
	await Promise.resolve();
	rescan(q);
	rescan(news);
	expect(scans).toBe(8);
	await vi.advanceTimersByTimeAsync(300);
	expect(scans).toBe(8);
});

test('a focused field rescans once until the page changes, not on every focus', async () => {
	vi.useFakeTimers();
	document.body.innerHTML = '<input id="q" type="search" />';
	const q = document.getElementById('q')!;
	let scans = 0;
	const rescan = watchPage(document, () => scans++);
	rescan();
	expect(scans).toBe(1);
	rescan(q);
	expect(scans).toBe(2);
	rescan(q);
	rescan(q);
	expect(scans).toBe(2);
	// The page changed: the next focus looks again.
	document.body.append(document.createElement('div'));
	await vi.advanceTimersByTimeAsync(300);
	expect(scans).toBe(3);
	rescan(q);
	expect(scans).toBe(4);
	rescan(q);
	expect(scans).toBe(4);
});

test("changes inside a page's open shadow roots are seen, also in one added later", async () => {
	vi.useFakeTimers();
	document.body.innerHTML = '<div id="early"></div>';
	const early = document
		.getElementById('early')!
		.attachShadow({ mode: 'open' });
	let seen: (Document | ShadowRoot)[] = [];
	const rescan = watchPage(document, (found) => (seen = found));
	rescan();
	expect(seen).toEqual([document, early]);
	seen = [];
	early.innerHTML = '<input id="sh" />';
	await vi.advanceTimersByTimeAsync(300);
	expect(seen).toEqual([document, early]);

	const late = document.createElement('div');
	late.attachShadow({ mode: 'open' });
	document.body.append(late);
	await vi.advanceTimersByTimeAsync(300);
	expect(seen).toEqual([document, early, late.shadowRoot]);
	seen = [];
	late.shadowRoot!.innerHTML = '<input />';
	await vi.advanceTimersByTimeAsync(300);
	expect(seen).toEqual([document, early, late.shadowRoot]);
	// Gone from the page: no longer scanned.
	late.remove();
	await vi.advanceTimersByTimeAsync(300);
	expect(seen).toEqual([document, early]);
});
