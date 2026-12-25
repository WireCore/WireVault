// @vitest-environment jsdom
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import autofill from '../entrypoints/autofill.content';
import type { MenuEvents } from '../entrypoints/inline-menu.content';
import type { Offer } from '../utils/saving';

// The question to save on a page that loaded after a sign-in: the autofill
// script as it starts in the top frame, the background's answers and the
// overlay stubbed. jsdom draws nothing: every input counts as shown,
// 100×20 px.
beforeAll(() => {
	HTMLElement.prototype.checkVisibility = () => true;
	Element.prototype.getBoundingClientRect = () =>
		({
			x: 0,
			y: 0,
			left: 0,
			top: 0,
			right: 100,
			bottom: 20,
			width: 100,
			height: 20,
		}) as DOMRect;
});

const OFFER: Offer = {
	id: 'c1',
	kind: 'save',
	host: 'bank.example',
	user: 'Ann@bank.test',
	sent: 'Ann@bank.test',
	vaults: [{ id: 'p', name: 'Private' }],
	vault: 'p',
};
let offer: Offer;
let sent: { type: string; [key: string]: unknown }[];
let events: Partial<MenuEvents>;
const menu = {
	host: document.createElement('wirevault-menu'),
	show: vi.fn(),
	list: vi.fn(),
	generator: vi.fn(),
	hint: vi.fn(),
	hide: vi.fn(),
	close: vi.fn(),
	enter: vi.fn(),
	offer: vi.fn(),
	passkey: vi.fn(),
};
beforeEach(() => {
	vi.clearAllMocks();
	offer = OFFER;
	sent = [];
	globalThis.wirevaultMenu = (e) => {
		events = e;
		return menu;
	};
	fakeBrowser.runtime.sendMessage = (async (message: { type: string }) => {
		sent.push(message);
		if (message.type === 'wirevault:menu') return true;
		// The question (again: refused, changed meanwhile).
		if (
			['wirevault:offer', 'wirevault:save', 'wirevault:never'].includes(
				message.type
			)
		)
			return offer;
		return null;
	}) as typeof fakeBrowser.runtime.sendMessage;
});

const flush = () => new Promise((done) => setTimeout(done, 20));
// The page after sending the form: the script starts on it.
async function load(html: string) {
	document.body.innerHTML = html;
	autofill.main(undefined as never);
	await flush();
}
const LOGIN = (user: string) => `<form>
	<input id="user" autocomplete="username" value="${user}" />
	<input id="pass" type="password" />
</form>`;

test('the sign-in form came again with the same user name: the sign-in failed, no question', async () => {
	await load(LOGIN('ann@bank.test'));
	expect(sent.map((m) => m.type)).toContain('wirevault:offer');
	expect(menu.offer).not.toHaveBeenCalled();
});

test('a page without that sign-in form asks; the answers name the capture shown', async () => {
	await load(`${LOGIN('')}<p>Welcome</p>`);
	expect(menu.offer).toHaveBeenCalledWith(OFFER);
	events.save!('p');
	await flush();
	expect(sent).toContainEqual({
		type: 'wirevault:save',
		vault: 'p',
		id: 'c1',
	});
	events.never!();
	await flush();
	expect(sent).toContainEqual({ type: 'wirevault:never', id: 'c1' });
	events.dismiss!();
	await flush();
	expect(sent).toContainEqual({ type: 'wirevault:dismiss', id: 'c1' });
	expect(menu.offer).toHaveBeenLastCalledWith(null);
});

test('the sign-in form with that user name rendered later takes the question back', async () => {
	await load('<p>Loading</p>');
	expect(menu.offer).toHaveBeenCalledWith(OFFER);
	document.body.innerHTML = LOGIN('ann@bank.test');
	await vi.waitFor(() => expect(menu.offer).toHaveBeenLastCalledWith(null), {
		timeout: 2000,
	});
	expect(sent.map((m) => m.type)).not.toContain('wirevault:dismiss');
});

test("a change form sent without a user name: a page showing the entry's name keeps the question (no oracle for the stored name)", async () => {
	// The question names the entry's user, the form sent none.
	offer = {
		id: 'c2',
		kind: 'update',
		several: false,
		host: 'bank.example',
		user: 'ann@bank.test',
		sent: '',
	};
	await load(LOGIN('ann@bank.test'));
	expect(menu.offer).toHaveBeenCalledWith(offer);
	// A page script tries the name in a sign-in form: the rescan keeps it.
	document.body.innerHTML = `<p>Guess</p>${LOGIN('ann@bank.test')}`;
	await new Promise((done) => setTimeout(done, 600));
	expect(menu.offer).toHaveBeenCalledTimes(1);
});
