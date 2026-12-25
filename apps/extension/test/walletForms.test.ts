// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://shop.test/checkout"}
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import autofill from '../entrypoints/autofill.content';
import type { MenuEvents } from '../entrypoints/inline-menu.content';
import { detectForms } from '../utils/forms/detect';
import { expiry, fillSlots, secure } from '../utils/forms/fill';

// Card and address forms on an https page (global constraints, "Karten und
// Adressen im Autofill"; Review Focus 4). jsdom has no layout: every
// element is `data-width`×`data-height` px (100×20 by default) at its
// `data-top` in a 1024×768 window, the topmost one at a point the last field
// there, or what `data-cover` names.
const rect = (el: Element) => {
	const d = (el as HTMLElement).dataset;
	const top = Number(d.top ?? 0);
	const width = Number(d.width ?? 100);
	const height = Number(d.height ?? 20);
	return {
		x: 0,
		y: top,
		left: 0,
		top,
		right: width,
		bottom: top + height,
		width,
		height,
	} as DOMRect;
};
beforeAll(() => {
	Element.prototype.getBoundingClientRect = function (this: Element) {
		return rect(this);
	};
	// `hidden` stands for anything CSS hides.
	HTMLElement.prototype.checkVisibility = function (this: HTMLElement) {
		return !this.hidden;
	};
	Document.prototype.elementsFromPoint = function (
		this: Document,
		x: number,
		y: number
	) {
		return [...this.querySelectorAll('input, select')]
			.filter((el) => {
				const r = rect(el);
				return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
			})
			.map((el) =>
				el instanceof HTMLElement && el.dataset.cover
					? document.getElementById(el.dataset.cover)!
					: el
			)
			.reverse();
	};
	autofill.main(undefined as never);
});

let sent: { type: string; [key: string]: unknown }[];
let replies: Record<string, unknown>;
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
const CARD = {
	ccName: 'Ann Example',
	ccNumber: '4111 1111 1111 1111',
	ccExp: '2027-03',
	ccCsc: '123',
};
beforeEach(() => {
	vi.clearAllMocks();
	sent = [];
	replies = {
		'wirevault:menu': true,
		'wirevault:candidates': {
			state: 'unlocked',
			candidates: [
				{
					id: 'visa',
					title: 'Visa',
					user: '•••• 1111',
					downgrade: false,
				},
			],
		},
		'wirevault:fill': CARD,
	};
	globalThis.wirevaultMenu = (e) => {
		events = e;
		return menu;
	};
	fakeBrowser.runtime.sendMessage = (async (message: { type: string }) => {
		sent.push(message);
		return replies[message.type];
	}) as typeof fakeBrowser.runtime.sendMessage;
});

const shortcut = () =>
	(
		fakeBrowser.runtime.onMessage as unknown as {
			trigger(...args: unknown[]): Promise<unknown>;
		}
	).trigger({ type: 'wirevault:shortcut' }, {}, () => {});
const settle = () => new Promise((done) => setTimeout(done, 350));
const flush = () => new Promise((done) => setTimeout(done, 10));
const el = <T = HTMLInputElement>(id: string) =>
	document.getElementById(id) as T;
// The forms found, each field by its id.
const shapes = (html: string) => {
	document.body.innerHTML = html;
	return detectForms([document]).map((f) => ({
		kind: f.kind,
		...(f.fields
			? Object.fromEntries(
					Object.entries(f.fields).map(([slot, field]) => [
						slot,
						field.id,
					])
				)
			: {}),
	}));
};

test('card and address fields by autocomplete, card sections included', () => {
	expect(
		shapes(`<form>
			<input id="n" autocomplete="cc-name" data-top="0" />
			<input id="num" autocomplete="billing cc-number" data-top="30" />
			<select id="m" autocomplete="cc-exp-month" data-top="60"></select>
			<select id="y" autocomplete="cc-exp-year" data-top="90"></select>
			<input id="c" autocomplete="cc-csc" data-top="120" />
			<input id="g" autocomplete="shipping given-name" data-top="150" />
			<input id="f" autocomplete="family-name" data-top="180" />
			<input id="s1" autocomplete="address-line1" data-top="210" />
			<input id="s2" autocomplete="address-line2" data-top="240" />
			<input id="z" autocomplete="postal-code" data-top="270" />
			<input id="city" autocomplete="address-level2" data-top="300" />
			<input id="r" autocomplete="address-level1" data-top="330" />
			<select id="co" autocomplete="country" data-top="360"></select>
			<input id="e" type="email" autocomplete="email" data-top="390" />
			<input id="t" type="tel" autocomplete="tel" data-top="420" />
		</form>`)
	).toEqual([
		{
			kind: 'card',
			ccName: 'n',
			ccNumber: 'num',
			ccExpMonth: 'm',
			ccExpYear: 'y',
			ccCsc: 'c',
		},
		{
			kind: 'address',
			givenName: 'g',
			familyName: 'f',
			line1: 's1',
			line2: 's2',
			postalCode: 'z',
			city: 'city',
			region: 'r',
			country: 'co',
			email: 'e',
			tel: 't',
		},
	]);
});

test('card and address fields by name, id, label and placeholder, English and German', () => {
	expect(
		shapes(`<form>
			<label for="a">Karteninhaber</label><input id="a" data-top="0" />
			<label for="b">Kartennummer</label><input id="b" data-top="30" />
			<input id="c" placeholder="MM / JJ" name="ablauf" data-top="60" />
			<label for="d">Prüfnummer</label><input id="d" data-top="90" />
			<label for="v">Vorname</label><input id="v" data-top="120" />
			<label for="l">Nachname</label><input id="l" data-top="150" />
			<label for="s">Straße und Hausnummer</label><input id="s" data-top="180" />
			<label for="p">PLZ</label><input id="p" data-top="210" />
			<label for="o">Ort</label><input id="o" data-top="240" />
			<label for="bl">Bundesland</label><input id="bl" data-top="270" />
			<label for="la">Land</label><select id="la" data-top="300"></select>
			<label for="m">E-Mail-Adresse</label><input id="m" data-top="330" />
			<label for="t">Telefon</label><input id="t" data-top="360" />
			<input id="q" name="coupon" placeholder="Gutscheincode" data-top="390" />
		</form>`)
	).toEqual([
		{ kind: 'card', ccName: 'a', ccNumber: 'b', ccExp: 'c', ccCsc: 'd' },
		{
			kind: 'address',
			givenName: 'v',
			familyName: 'l',
			street: 's',
			postalCode: 'p',
			city: 'o',
			region: 'bl',
			country: 'la',
			email: 'm',
			tel: 't',
		},
	]);
	expect(
		shapes(`<form>
			<input id="num" name="cardnumber" data-top="0" />
			<select id="m" name="exp_month" data-top="30"></select>
			<select id="y" name="exp_year" data-top="60"></select>
			<input id="cvc" name="card[cvc]" data-top="90" />
		</form>`)
	).toEqual([
		{
			kind: 'card',
			ccNumber: 'num',
			ccExpMonth: 'm',
			ccExpYear: 'y',
			ccCsc: 'cvc',
		},
	]);
});

test('not a card form without a number or cc autocomplete; no address form from e-mail and phone alone; a login stays a login', () => {
	// "Valid until" and a code: no card (a voucher, say), no check code
	// guessed from "code".
	expect(
		shapes(`<form>
			<input id="x" name="valid_until" data-top="0" />
			<input id="y" name="code" data-top="30" />
		</form>`)
	).toEqual([]);
	expect(
		shapes(`<form>
			<input id="e" type="email" name="email" data-top="0" />
			<input id="t" type="tel" name="phone" data-top="30" />
		</form>`)
	).toEqual([]);
	expect(
		shapes(`<form>
			<input id="user" type="email" name="email" data-top="0" />
			<input id="pass" type="password" data-top="30" />
		</form>`).map((f) => f.kind)
	).toEqual(['login']);
});

test('no false card fields: "valid" e-mail and postal code, express, gift, loyalty and customer cards', () => {
	expect(
		shapes(`<form>
			<input id="gift" name="giftcard_number" data-top="0" />
			<label for="kk">Kundenkartennummer</label><input id="kk" data-top="30" />
			<label for="gk">Geschenkkartennummer</label><input id="gk" data-top="60" />
			<input id="mail" placeholder="Enter a valid e-mail" data-top="90" />
			<input id="plz" placeholder="Bitte gültige PLZ" data-top="120" />
			<input id="ship" name="express_shipping" data-top="150" />
			<input id="num" name="cardnumber" data-top="180" />
			<input id="exp" name="cc-exp" placeholder="MM/YY" data-top="210" />
		</form>`)
	).toEqual([
		{ kind: 'card', ccNumber: 'num', ccExp: 'exp' },
		{ kind: 'address', email: 'mail', postalCode: 'plz' },
	]);
	// A loyalty card alone is no card form.
	expect(
		shapes(`<form>
			<label for="l">Loyalty card number</label><input id="l" data-top="0" />
			<label for="m">Membership card no</label><input id="m" data-top="30" />
		</form>`)
	).toEqual([]);
	// "exp" only as a word of its own or before month and year.
	expect(
		shapes(`<form>
			<input id="num" autocomplete="cc-number" data-top="0" />
			<input id="xp" name="experience" data-top="30" />
			<input id="xm" name="exp_month" data-top="60" />
			<input id="xy" name="expiry-year" data-top="90" />
		</form>`)
	).toEqual([
		{ kind: 'card', ccNumber: 'num', ccExpMonth: 'xm', ccExpYear: 'xy' },
	]);
});

test('only one card field: a card form with that field and nothing else', () => {
	expect(
		shapes(`<input id="num" autocomplete="cc-number" data-top="0" />`)
	).toEqual([{ kind: 'card', ccNumber: 'num' }]);
	const [form] = detectForms([document]);
	expect(fillSlots(form, CARD)).toEqual({ filled: 1, missed: 0 });
	expect(el('num').value).toBe('4111111111111111');
});

test('a check code only into a clear check code field', () => {
	expect(
		shapes(`<form>
			<input id="num" autocomplete="cc-number" data-top="0" />
			<input id="pin" name="pin" data-top="30" />
			<input id="sec" name="security" data-top="60" />
			<input id="otp" name="verification" data-top="90" />
		</form>`)
	).toEqual([{ kind: 'card', ccNumber: 'num' }]);
	const [form] = detectForms([document]);
	fillSlots(form, CARD);
	for (const id of ['pin', 'sec', 'otp']) expect(el(id).value, id).toBe('');
});

test('hidden fields are neither found nor filled; fields out of view stay empty with a count', () => {
	shapes(`<form>
		<input id="trap-num" autocomplete="cc-number" hidden data-top="0" />
		<input id="num" autocomplete="cc-number" data-top="30" />
		<div aria-hidden="true">
			<input id="trap-csc" autocomplete="cc-csc" data-top="60" />
		</div>
		<input id="csc" autocomplete="cc-csc" data-top="2000" />
	</form>`);
	const [form] = detectForms([document]);
	expect(Object.keys(form.fields!)).toEqual(['ccNumber', 'ccCsc']);
	expect(form.fields!.ccNumber!.id).toBe('num');
	// Moved away after it was found.
	expect(fillSlots(form, CARD)).toEqual({ filled: 1, missed: 1 });
	for (const id of ['trap-num', 'trap-csc', 'csc'])
		expect(el(id).value, id).toBe('');
});

const input = (attrs: string) => {
	document.body.innerHTML = `<label for="f">Expiry</label><input id="f" ${attrs} />`;
	return el('f');
};
const select = (options: string[]) => {
	document.body.innerHTML = `<select id="f">${options
		.map((o) => `<option ${o}</option>`)
		.join('')}</select>`;
	return el<HTMLSelectElement>('f');
};

test('tiny, faint, covered or clipped card and address fields are neither found nor filled', () => {
	shapes(`<form>
		<input id="g" autocomplete="given-name" data-top="0" />
		<input id="e" autocomplete="email" data-top="30" />
		<input id="tiny" autocomplete="street-address" data-width="4" data-height="4" data-top="60" />
		<input id="faint" autocomplete="postal-code" style="opacity: 0.05" data-top="90" />
		<div style="opacity: 0.2"><div style="opacity: 0.3">
			<input id="nested" autocomplete="tel" data-top="120" />
		</div></div>
		<input id="city" autocomplete="address-level2" data-top="150" data-cover="cover" />
		<div id="cover"></div>
	</form>`);
	const [form] = detectForms([document]);
	expect(Object.keys(form.fields!)).toEqual(['givenName', 'email', 'city']);
	// The covered (or clipped) field fails the fill-time hit test.
	expect(
		fillSlots(form, {
			givenName: 'Ann',
			email: 'ann@example.test',
			city: 'Berlin',
			street: 'Hauptstraße 1',
			postalCode: '10115',
			tel: '+49 30 123',
		})
	).toEqual({ filled: 2, missed: 1 });
	for (const id of ['tiny', 'faint', 'nested', 'city'])
		expect(el(id).value, id).toBe('');
});

test('a card form that sends to http gets no number and no check code, even through a field named "action"', () => {
	shapes(`<form action="http://shop.test/pay">
		<input id="num" autocomplete="cc-number" data-top="0" />
		<input id="name" autocomplete="cc-name" data-top="30" />
		<input id="csc" autocomplete="cc-csc" data-top="60" />
	</form>`);
	expect(secure(el('num'))).toBe(false);
	const [form] = detectForms([document]);
	expect(fillSlots(form, CARD)).toEqual({ filled: 1, missed: 0 });
	expect(el('num').value).toBe('');
	expect(el('csc').value).toBe('');
	expect(el('name').value).toBe('Ann Example');
	document.body.innerHTML = `<form action="http://shop.test/pay">
		<input name="action" value="https://shop.test/" />
		<input id="num" autocomplete="cc-number" />
	</form>`;
	expect(secure(el('num'))).toBe(false);
	document.body.innerHTML = `<form action="/pay"><input id="num" /></form>`;
	expect(secure(el('num'))).toBe(true);
	document.body.innerHTML = `<input id="num" />`;
	expect(secure(el('num'))).toBe(true);
	// A submit button's formaction is a target like the action, also one
	// outside the form that names it.
	for (const button of [
		'<button formaction="http://shop.test/pay">Pay</button>',
		'<input type="submit" formaction="http://shop.test/pay" />',
		'<input type="image" formaction="http://shop.test/pay" />',
	]) {
		document.body.innerHTML = `<form action="/pay"><input id="num" />${button}</form>`;
		expect(secure(el('num')), button).toBe(false);
	}
	document.body.innerHTML = `<form id="f" action="/pay"><input id="num" /></form>
		<button form="f" formaction="http://shop.test/pay">Pay</button>`;
	expect(secure(el('num'))).toBe(false);
	document.body.innerHTML = `<form action="/pay"><input id="num" />
		<button formaction="/pay/now">Pay</button></form>
		<form><button formaction="http://shop.test/other">Other</button></form>`;
	expect(secure(el('num'))).toBe(true);
});

test('the expiry in one field, as the field asks for it', () => {
	const at = (attrs: string) => expiry(input(attrs), 'ccExp', '2027-03');
	expect(at('')).toBe('03/27');
	expect(at('placeholder="MM/YY"')).toBe('03/27');
	expect(at('placeholder="MM / YY"')).toBe('03 / 27');
	expect(at('placeholder="MM/YYYY"')).toBe('03/2027');
	expect(at('placeholder="MM/JJJJ"')).toBe('03/2027');
	expect(at('placeholder="MMYY"')).toBe('0327');
	expect(at('placeholder="MM-JJ"')).toBe('03-27');
	expect(at('aria-label="Gültig bis (MM/JJ)"')).toBe('03/27');
	expect(at('maxlength="4"')).toBe('0327');
	expect(at('maxlength="5"')).toBe('03/27');
	expect(at('maxlength="7"')).toBe('03/2027');
	expect(at('placeholder="MM / YY" maxlength="7"')).toBe('03 / 27');
	// A placeholder the field's limit or pattern does not take.
	expect(at('placeholder="MM/YY" maxlength="4"')).toBe('0327');
	expect(at('placeholder="MM/YYYY" maxlength="5"')).toBe('03/27');
	expect(at('placeholder="MM/YY" pattern="\\d{2}/\\d{4}"')).toBe('03/2027');
	expect(at('pattern="\\d{2}/\\d{4}"')).toBe('03/2027');
	expect(at('pattern="\\d{4}"')).toBe('0327');
	expect(at('pattern="\\d{2} / \\d{2}"')).toBe('03 / 27');
	// Nothing fits: nothing goes in.
	expect(at('maxlength="3"')).toBeUndefined();
	// Not a stored expiry.
	expect(expiry(input(''), 'ccExp', '03/27')).toBeUndefined();
	expect(
		expiry(select(['value="">--', '>03/27', '>04/27']), 'ccExp', '2027-03')
	).toBe('03/27');
});

test('the expiry month and year in their own fields: inputs with two or four digits, selects by number or name', () => {
	const month = (f: HTMLInputElement | HTMLSelectElement, m = '2027-03') =>
		expiry(f, 'ccExpMonth', m);
	const year = (f: HTMLInputElement | HTMLSelectElement) =>
		expiry(f, 'ccExpYear', '2027-03');
	expect(month(input(''))).toBe('03');
	expect(year(input(''))).toBe('2027');
	expect(year(input('maxlength="2"'))).toBe('27');
	expect(year(input('placeholder="YY"'))).toBe('27');
	expect(year(input('placeholder="JJJJ"'))).toBe('2027');
	expect(year(input('placeholder="JJJJ" maxlength="4"'))).toBe('2027');

	const numbers = Array.from(
		{ length: 12 },
		(_, i) => `value="${i + 1}">${i + 1}`
	);
	expect(month(select(['value="">Monat', ...numbers]))).toBe('3');
	const padded = Array.from(
		{ length: 12 },
		(_, i) => `value="m${i}">${String(i + 1).padStart(2, '0')}`
	);
	expect(month(select(padded))).toBe('m2');
	const de = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli'];
	expect(month(select(de.map((n) => `>${n}`)))).toBe('März');
	expect(month(select(de.map((n) => `>${n}`)), '2027-07')).toBe('Juli');
	const en = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul'];
	expect(month(select(en.map((n) => `>${n}`)), '2027-05')).toBe('May');
	expect(
		month(select(['value="01">01 - Januar', 'value="03">03 - März']))
	).toBe('03');
	expect(year(select(['>2026', '>2027', '>2028']))).toBe('2027');
	expect(year(select(['value="26">26', 'value="27">27']))).toBe('27');
	expect(year(select(['>2030']))).toBeUndefined();
});

test('an address form: street lines, a country by name or code, e-mail and phone', () => {
	shapes(`<form>
		<input id="name" autocomplete="name" data-top="0" />
		<input id="l1" autocomplete="address-line1" data-top="30" />
		<input id="l2" autocomplete="address-line2" data-top="60" />
		<input id="z" autocomplete="postal-code" data-top="90" />
		<select id="co" autocomplete="country" data-top="120">
			<option value="">–</option>
			<option value="AT">Österreich</option>
			<option value="DE">Deutschland</option>
		</select>
		<input id="e" type="email" autocomplete="email" data-top="150" />
	</form>`);
	const [form] = detectForms([document]);
	fillSlots(form, {
		name: 'Ann Example',
		street: 'Hauptstraße 1\nHinterhaus',
		postalCode: '10115',
		country: 'deutschland',
		email: 'ann@example.test',
	});
	expect(el('name').value).toBe('Ann Example');
	expect(el('l1').value).toBe('Hauptstraße 1');
	expect(el('l2').value).toBe('Hinterhaus');
	expect(el('z').value).toBe('10115');
	expect(el<HTMLSelectElement>('co').value).toBe('DE');
	expect(el('e').value).toBe('ann@example.test');
	// A country the select does not have stays unchosen.
	el<HTMLSelectElement>('co').value = '';
	fillSlots(form, { country: 'Narnia' });
	expect(el<HTMLSelectElement>('co').value).toBe('');
});

const CHECKOUT = `<form>
	<input id="num" autocomplete="cc-number" data-top="0" />
	<input id="exp" autocomplete="cc-exp" placeholder="MM / YY" data-top="30" />
	<input id="csc" autocomplete="cc-csc" data-top="60" />
</form>`;

test('nothing is filled until the user picks a card; then the card goes in, asked for as a card', async () => {
	document.body.innerHTML = CHECKOUT;
	await settle();
	el('num').focus();
	await flush();
	expect(menu.show).toHaveBeenCalledWith(el('num'));
	expect(sent.map((m) => m.type)).not.toContain('wirevault:fill');
	for (const id of ['num', 'exp', 'csc']) expect(el(id).value).toBe('');

	events.icon!();
	await flush();
	expect(sent).toContainEqual({ type: 'wirevault:candidates', kind: 'card' });
	events.pick!('visa');
	await flush();
	expect(sent).toContainEqual({
		type: 'wirevault:fill',
		id: 'visa',
		kind: 'card',
		slots: ['ccNumber', 'ccExp', 'ccCsc'],
	});
	expect(el('num').value).toBe('4111111111111111');
	expect(el('exp').value).toBe('03 / 27');
	expect(el('csc').value).toBe('123');
	// Counted as used once it went in.
	expect(sent.at(-1)).toEqual({
		type: 'wirevault:used',
		id: 'visa',
		kind: 'card',
	});
});

test('the shortcut opens the list even for the only card, also when the page moved the focus there; a refused fill puts nothing in', async () => {
	document.body.innerHTML = `<form>
		<input id="user" autocomplete="username" data-top="300" />
		<input id="pass" type="password" data-top="330" />
	</form>${CHECKOUT}`;
	await settle();
	el('user').focus();
	// The page sees the shortcut's keys first and moves the focus.
	addEventListener('keydown', () => el('num').focus(), { once: true });
	dispatchEvent(new KeyboardEvent('keydown', { key: 'Control' }));
	void shortcut();
	await flush();
	expect(sent).toContainEqual({ type: 'wirevault:candidates', kind: 'card' });
	expect(menu.list).toHaveBeenCalled();
	expect(sent.map((m) => m.type)).not.toContain('wirevault:fill');
	for (const id of ['num', 'exp', 'csc']) expect(el(id).value).toBe('');
	events.pick!('visa');
	await flush();
	expect(el('num').value).toBe('4111111111111111');

	document.body.innerHTML = CHECKOUT;
	await settle();
	replies['wirevault:fill'] = {};
	el('num').focus();
	await flush();
	events.pick!('visa');
	await flush();
	expect(el('num').value).toBe('');
});

test('an address that asks first (the background says the page is http): the shortcut opens the list instead of filling', async () => {
	document.body.innerHTML = `<form>
		<input id="g" autocomplete="given-name" data-top="0" />
		<input id="f" autocomplete="family-name" data-top="30" />
	</form>`;
	await settle();
	replies['wirevault:candidates'] = {
		state: 'unlocked',
		candidates: [
			{ id: 'home', title: 'Home', user: 'Ann', downgrade: 'http' },
		],
	};
	void shortcut();
	await flush();
	expect(sent).toContainEqual({
		type: 'wirevault:candidates',
		kind: 'address',
	});
	expect(sent.map((m) => m.type)).not.toContain('wirevault:fill');
	expect(menu.list).toHaveBeenCalled();
	expect(el('g').value).toBe('');
});

test('the shortcut opens the list for the only address too, and nothing counts as used when nothing went in', async () => {
	document.body.innerHTML = `<form>
		<input id="g" autocomplete="given-name" data-top="0" />
		<input id="f" autocomplete="family-name" data-top="30" />
	</form>`;
	await settle();
	replies['wirevault:candidates'] = {
		state: 'unlocked',
		candidates: [
			{ id: 'home', title: 'Home', user: 'Ann', downgrade: false },
		],
	};
	replies['wirevault:fill'] = {};
	void shortcut();
	await flush();
	expect(menu.list).toHaveBeenCalled();
	expect(sent.map((m) => m.type)).not.toContain('wirevault:fill');
	events.pick!('home');
	await flush();
	expect(sent.map((m) => m.type)).toContain('wirevault:fill');
	expect(sent.map((m) => m.type)).not.toContain('wirevault:used');
});
