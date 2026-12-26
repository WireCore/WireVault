// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import autofill from '../entrypoints/autofill.content';
import type { Menu, MenuEvents } from '../entrypoints/inline-menu.content';
import { detectForms } from '../utils/forms/detect';
import { fillSlots } from '../utils/forms/fill';
import { dispatchTrusted } from './trusted';

// The autofill script in a page, the background's answers and the overlay
// stubbed. jsdom has no layout: every element is 100×20 px at its `data-top`
// in a 1024×768 window, and the topmost one at a point is the input there.
const rect = (el: Element) => {
	const top = Number((el as HTMLElement).dataset.top ?? 0);
	return {
		x: 0,
		y: top,
		left: 0,
		top,
		right: 100,
		bottom: top + 20,
		width: 100,
		height: 20,
	} as DOMRect;
};
beforeAll(() => {
	Element.prototype.getBoundingClientRect = function (this: Element) {
		return rect(this);
	};
	HTMLElement.prototype.checkVisibility = () => true;
	Document.prototype.elementsFromPoint = function (
		this: Document,
		x: number,
		y: number
	) {
		return [...this.querySelectorAll('input')].filter((el) => {
			const r = rect(el);
			return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
		});
	};
});

// Each test runs its own script instance: what the script registers on the
// page (listeners, the mutation observer, the runtime listener) is taken
// away again afterwards, so no test depends on the one before it.
const undo: (() => void)[] = [];
const track = (target: EventTarget) => {
	// Called with the caller's `this` below, never detached.
	// eslint-disable-next-line @typescript-eslint/unbound-method
	const add = target.addEventListener;
	vi.spyOn(target, 'addEventListener').mockImplementation(function (
		this: EventTarget,
		...args: Parameters<EventTarget['addEventListener']>
	) {
		undo.push(() => target.removeEventListener(args[0], args[1], args[2]));
		return add.apply(this, args);
	});
};
const Observer = MutationObserver;
function startScript() {
	track(window);
	track(document);
	globalThis.MutationObserver = class extends Observer {
		constructor(callback: MutationCallback) {
			super(callback);
			undo.push(() => this.disconnect());
		}
	};
	autofill.main(undefined as never);
	globalThis.MutationObserver = Observer;
}
afterEach(() => {
	vi.restoreAllMocks();
	for (const done of undo.splice(0)) done();
	fakeBrowser.runtime.onMessage.removeAllListeners();
	// A timer of this instance still running reaches a cut-off script (it
	// stops at its next message), never the next test's overlay.
	fakeBrowser.runtime.sendMessage = () => {
		throw new Error('Extension context invalidated.');
	};
	document.body.innerHTML = '';
});

let sent: { type: string; [key: string]: unknown }[];
let replies: Record<string, unknown>;
let events: Partial<MenuEvents>;
const menu = {
	host: document.createElement('wirevault-menu'),
	// The overlay puts itself back into a rebuilt page.
	show: vi.fn(() => document.body.append(menu.host)),
	list: vi.fn(),
	generator: vi.fn(),
	hint: vi.fn(),
	hide: vi.fn(),
	close: vi.fn(),
	enter: vi.fn(),
	offer: vi.fn(),
	passkey: vi.fn(),
};
const overlay = (e: Partial<MenuEvents>) => {
	events = e;
	document.body.append(menu.host);
	return menu as unknown as Menu;
};

beforeEach(() => {
	vi.clearAllMocks();
	sent = [];
	replies = {
		'wirevault:menu': true,
		'wirevault:candidates': {
			state: 'unlocked',
			candidates: [
				{ id: 'bank', title: 'Bank', user: 'ann', downgrade: false },
			],
		},
		'wirevault:fill': { user: 'ann', password: 'Secret-1', hasCode: true },
		'wirevault:copy-code': true,
	};
	globalThis.wirevaultMenu = overlay;
	fakeBrowser.runtime.sendMessage = (async (message: { type: string }) => {
		sent.push(message);
		return replies[message.type];
	}) as typeof fakeBrowser.runtime.sendMessage;
	startScript();
});

const settle = () => new Promise((done) => setTimeout(done, 350));
const flush = () => new Promise((done) => setTimeout(done, 10));
async function page(html: string) {
	document.body.innerHTML = html;
	await settle();
}
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
async function focus(id: string) {
	input(id).focus();
	await flush();
}
const types = () => sent.map((m) => m.type);

const SPLIT = `<form>
	<input id="user" autocomplete="username" data-top="100" />
	<input id="pass" type="password" data-top="3000" />
</form>`;

test("only the background's yes loads the overlay: no answer or any other answer shows none", async () => {
	await page(SPLIT);
	for (const answer of [undefined, 1, 'true', {}]) {
		replies['wirevault:menu'] = answer;
		await focus('user');
		await focus('pass');
		expect(menu.show, JSON.stringify(answer)).not.toHaveBeenCalled();
	}
	expect(types().filter((t) => t === 'wirevault:menu')).toHaveLength(8);
});

test('a page element named wirevaultMenu is no overlay (DOM clobbering)', async () => {
	await page(SPLIT);
	globalThis.wirevaultMenu = document.createElement(
		'img'
	) as unknown as typeof globalThis.wirevaultMenu;
	await focus('user');
	expect(menu.show).not.toHaveBeenCalled();
	globalThis.wirevaultMenu = overlay;
	await focus('pass');
	expect(menu.show).toHaveBeenCalledWith(input('pass'));
});

test('a split form: the field below the window stays empty with a hint, the code is copied after the fill', async () => {
	await page(SPLIT);
	await focus('user');
	events.pick!('bank');
	await flush();
	expect(input('user').value).toBe('ann');
	expect(input('pass').value).toBe('');
	expect(types()).toContain('wirevault:copy-code');
	expect(menu.hint).toHaveBeenCalledWith(input('user'), ['unseen', 'copied']);
});

test('nothing filled: no code in the clipboard', async () => {
	await page(SPLIT);
	await focus('user');
	input('user').disabled = true;
	events.pick!('bank');
	await flush();
	expect(input('user').value).toBe('');
	expect(types()).toContain('wirevault:fill');
	expect(types()).not.toContain('wirevault:copy-code');
	expect(menu.hint).toHaveBeenCalledWith(input('user'), ['unseen']);
});

test('a filled form with a code: only the copy hint', async () => {
	await page(`<form>
		<input id="user" autocomplete="username" data-top="100" />
		<input id="pass" type="password" data-top="140" />
	</form>`);
	await focus('user');
	events.pick!('bank');
	await flush();
	expect(input('pass').value).toBe('Secret-1');
	expect(menu.hint).toHaveBeenCalledWith(input('user'), ['copied']);
});

test('the shortcut while locked fills nothing and asks to unlock', async () => {
	await page(SPLIT);
	replies['wirevault:candidates'] = { state: 'locked' };
	input('user').focus();
	await (
		fakeBrowser.runtime.onMessage as unknown as {
			trigger(...args: unknown[]): Promise<unknown>;
		}
	).trigger({ type: 'wirevault:shortcut' }, {}, () => {});
	await flush();
	expect(types()).toContain('wirevault:unlock');
	expect(types()).not.toContain('wirevault:fill');
	expect(input('user').value).toBe('');
});

// Real keys are left to the e2e specs (jsdom cannot make trusted ones).
test('a synthetic arrow down on the field opens nothing', async () => {
	await page(SPLIT);
	await focus('user');
	input('user').dispatchEvent(
		new KeyboardEvent('keydown', {
			key: 'ArrowDown',
			bubbles: true,
			composed: true,
		})
	);
	await flush();
	expect(types()).not.toContain('wirevault:candidates');
	expect(menu.list).not.toHaveBeenCalled();
});

const trigger = (message: object) =>
	(
		fakeBrowser.runtime.onMessage as unknown as {
			trigger(...args: unknown[]): Promise<unknown>;
		}
	).trigger(message, {}, () => {});

test("a page's input listener on window (capture) cannot swap the typed password for a guess", async () => {
	await page(`<form id="login">
		<input id="user" autocomplete="username" data-top="100" />
		<input id="pass" type="password" data-top="140" />
	</form>`);
	// The page's script runs after the extension's (document_start).
	const swap = () => (input('pass').value = 'Guess-1');
	addEventListener('input', swap, true);
	try {
		input('pass').value = 'Secret-1';
		dispatchTrusted(
			input('pass'),
			new InputEvent('input', { bubbles: true, composed: true })
		);
		document
			.getElementById('login')!
			.dispatchEvent(new Event('submit', { cancelable: true }));
		await flush();
	} finally {
		removeEventListener('input', swap, true);
	}
	// What the user typed went out, the guess never: the page changed the
	// typed value, so it is withdrawn.
	expect(JSON.stringify(sent)).not.toContain('Guess-1');
	expect(sent.filter((m) => m.type === 'wirevault:submitted')).toMatchObject([
		{ password: 'Secret-1' },
	]);
	expect(sent.at(-1)).toMatchObject({ type: 'wirevault:withdraw' });
});

test('a click on the icon while locked unlocks, and then the list opens', async () => {
	await page(SPLIT);
	await focus('user');
	replies['wirevault:candidates'] = { state: 'locked' };
	events.icon!();
	await flush();
	expect(types()).toContain('wirevault:unlock');
	expect(menu.list).not.toHaveBeenCalled();
	replies['wirevault:candidates'] = {
		state: 'unlocked',
		candidates: [
			{ id: 'bank', title: 'Bank', user: 'ann', downgrade: false },
		],
	};
	await trigger({ type: 'wirevault:unlocked' });
	await flush();
	expect(menu.list).toHaveBeenCalledWith([
		{ id: 'bank', title: 'Bank', user: 'ann', downgrade: false },
	]);
});

test('a registration form the background offers no generator gets none, and the overlay goes', async () => {
	await page(`<form>
		<input id="email" autocomplete="email" data-top="100" />
		<input id="new" type="password" autocomplete="new-password" data-top="140" />
	</form>`);
	replies['wirevault:generator'] = { state: 'unlocked', offered: false };
	await focus('new');
	menu.hide.mockClear();
	events.icon!();
	await flush();
	expect(types()).toContain('wirevault:generator');
	expect(menu.generator).not.toHaveBeenCalled();
	expect(menu.hide).toHaveBeenCalled();
});

// This page is http (jsdom's http://localhost:3000): Review Focus 4.
const CARD_FORM = `<form>
	<input id="name" autocomplete="cc-name" data-top="100" />
	<input id="num" autocomplete="cc-number" data-top="140" />
	<input id="csc" autocomplete="cc-csc" data-top="180" />
</form>`;

test('a card form on an http page gets no icon, no shortcut and no card', async () => {
	await page(CARD_FORM);
	replies['wirevault:fill'] = { ccName: 'Ann', ccNumber: '4111', ccCsc: '1' };
	await focus('num');
	expect(menu.show).not.toHaveBeenCalled();
	await trigger({ type: 'wirevault:shortcut' });
	await flush();
	expect(types()).not.toContain('wirevault:candidates');
	expect(types()).not.toContain('wirevault:fill');
	for (const id of ['name', 'num', 'csc']) expect(input(id).value).toBe('');
});

test('even handed a card on an http page, the fill puts no number and no check code in', () => {
	document.body.innerHTML = CARD_FORM;
	const [form] = detectForms([document]);
	expect(form.kind).toBe('card');
	expect(
		fillSlots(form, { ccName: 'Ann', ccNumber: '4111', ccCsc: '123' })
	).toEqual({ filled: 1, missed: 0 });
	expect(input('name').value).toBe('Ann');
	expect(input('num').value).toBe('');
	expect(input('csc').value).toBe('');
});

test('an address form on an http page is offered, as an address', async () => {
	await page(`<form>
		<input id="given" autocomplete="given-name" data-top="100" />
		<input id="zip" autocomplete="postal-code" data-top="140" />
	</form>`);
	await focus('given');
	expect(menu.show).toHaveBeenCalledWith(input('given'));
	events.icon!();
	await flush();
	expect(sent).toContainEqual({
		type: 'wirevault:candidates',
		kind: 'address',
	});
});

test('after an extension update (context invalidated) the overlay goes away and stays away', async () => {
	await page(SPLIT);
	await focus('user');
	expect(menu.host.isConnected).toBe(true);
	fakeBrowser.runtime.sendMessage = () => {
		throw new Error('Extension context invalidated.');
	};
	events.icon!();
	await flush();
	expect(menu.host.isConnected).toBe(false);
	menu.show.mockClear();
	await focus('pass');
	expect(menu.show).not.toHaveBeenCalled();
	expect(menu.host.isConnected).toBe(false);
});
