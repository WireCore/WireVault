import {
	expect,
	test,
	type Locator,
	type Page,
	type Worker,
} from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertE2eDatabase } from '../../web/e2e/database';
import {
	ADMIN,
	MASTER_PASSWORD,
	newItem,
	quietStart,
	readCodesAndContinue,
	save,
	setMasterPassword,
	submitCredentials,
} from '../../web/e2e/helpers';
import { connectExtension, launch, serveFixtures } from './helpers';

// What `evaluate` runs in the service worker has the `chrome` API.
declare const chrome: typeof browser;

// Cards and addresses in the autofill (global constraints, "Karten und
// Adressen im Autofill"; Review Focus 4). Needs the e2e build (`npm run
// build:e2e`), see connect.spec.ts. The fixture pages come over https (a
// test certificate the browser accepts) and over http.
test.setTimeout(240_000);
test.use({ actionTimeout: 20_000 });

test.beforeAll(() => quietStart());
test.beforeEach(() => {
	assertE2eDatabase();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
});

// A throwaway self-signed certificate for the https fixture server.
function certificate(dir: string) {
	const key = join(dir, 'key.pem');
	const cert = join(dir, 'cert.pem');
	execFileSync('openssl', [
		'req',
		'-x509',
		'-newkey',
		'ec',
		'-pkeyopt',
		'ec_paramgen_curve:prime256v1',
		'-nodes',
		'-keyout',
		key,
		'-out',
		cert,
		'-days',
		'1',
		'-subj',
		'/CN=shop.test',
	]);
	return {
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- the files openssl just wrote
		key: readFileSync(key),
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- the files openssl just wrote
		cert: readFileSync(cert),
	};
}

// What the autofill script in each frame of the tab showing `url` gets for
// `message` from the background, by frame host: what a page's frame could
// ask for, whatever its overlay shows.
const forged = (worker: Worker, url: string, message: object) =>
	worker.evaluate(
		async ([shown, sent]) => {
			const tab = (await chrome.tabs.query({})).find(
				(t) => t.url === shown
			);
			const all = await chrome.scripting.executeScript({
				target: { tabId: tab?.id ?? -1, allFrames: true },
				func: async (m: object): Promise<[string, unknown]> => [
					location.hostname,
					await chrome.runtime.sendMessage(m),
				],
				args: [sent],
			});
			return Object.fromEntries(all.map((r) => r.result as never));
		},
		[url, message] as const
	);

// The forms the autofill script found in each frame, by frame host.
const found = (worker: Worker, url: string) =>
	worker.evaluate(async (shown) => {
		const tab = (await chrome.tabs.query({})).find((t) => t.url === shown);
		const tabId = tab?.id ?? -1;
		const all = await chrome.scripting.executeScript({
			target: { tabId, allFrames: true },
			func: () => location.hostname,
		});
		const kinds: Record<string, string[] | undefined> = {};
		for (const { frameId, result } of all) {
			const reply = (await chrome.tabs
				.sendMessage(tabId, { type: 'wirevault:forms' }, { frameId })
				.catch(() => null)) as { forms: { kind: string }[] } | null;
			kinds[String(result)] = reply?.forms.map((f) => f.kind);
		}
		return kinds;
	}, url);

// The shortcut as the background's command handler sends it.
const shortcut = (worker: Worker, url: string) =>
	worker.evaluate(async (shown) => {
		const tab = (await chrome.tabs.query({})).find((t) => t.url === shown);
		await chrome.tabs
			.sendMessage(tab?.id ?? -1, { type: 'wirevault:shortcut' })
			.catch(() => {});
	}, url);

async function card(page: Page) {
	await newItem(page, 'card', 'Visa');
	await page.getByTestId('value-cardholder').fill('Ann Example');
	await page.getByTestId('value-number').fill('4111 1111 1111 1111');
	const [month, year] = await page
		.getByTestId('field-expiry')
		.getByRole('spinbutton')
		.all();
	await month.click();
	await page.keyboard.type('03');
	await year.click();
	await page.keyboard.type('2027');
	await page.getByTestId('value-cvv').fill('123');
	await save(page);
}

async function identity(page: Page) {
	await newItem(page, 'identity', 'Home');
	await page.getByTestId('value-firstName').fill('Ann');
	await page.getByTestId('value-lastName').fill('Example');
	await page.getByTestId('value-email').fill('ann@example.test');
	await page.getByTestId('value-address-street').fill('Hauptstraße 1');
	await page.getByTestId('value-address-postalCode').fill('10115');
	await page.getByTestId('value-address-city').fill('Berlin');
	await page.getByTestId('value-address-country').fill('Deutschland');
	await save(page);
}

test('fills cards and addresses only after a pick, never on http, into foreign frames or hidden fields', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	const plain = await serveFixtures();
	const tls = await serveFixtures(certificate(dir));
	const { context, worker, popupUrl } = await launch(join(dir, 'profile'), [
		'--ignore-certificate-errors',
	]);
	const https = (host: string, page: string) =>
		`https://${host}:${tls.port}/${page}`;
	const http = (host: string, page: string) =>
		`http://${host}:${plain.port}/${page}`;
	try {
		const web = await context.newPage();
		await web.goto('/');
		await submitCredentials(web, ADMIN, 'Create account');
		await setMasterPassword(web, MASTER_PASSWORD);
		await readCodesAndContinue(web);
		await card(web);
		await identity(web);
		await web.close();
		const popup = await connectExtension(context, popupUrl);
		await popup.getByLabel('Master password').fill(MASTER_PASSWORD);
		await popup.getByRole('button', { name: 'Unlock' }).click();
		await expect(popup.getByTestId('vault')).toBeVisible();

		const page = await context.newPage();
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		const menu = (id: string) =>
			page.locator(`wirevault-menu [data-testid="${id}"]`);
		const items = menu('menu-item');
		// The overlay ignores clicks in its first 300 ms.
		async function press(target: Locator) {
			await target.waitFor();
			await page.waitForTimeout(350);
			await target.click();
		}
		const value = (id: string) => page.locator(`#${id}`);
		const empty = async (...ids: string[]) => {
			for (const id of ids) await expect(value(id), id).toHaveValue('');
		};

		// An https card form: found, nothing filled on its own (also not
		// after a focus); after the pick the card goes in, decoys stay empty.
		await page.goto(https('shop.test', 'card.html'));
		await expect
			.poll(() => found(worker, page.url()))
			.toEqual({ 'shop.test': ['card'] });
		await value('number').click();
		await page.waitForTimeout(1000);
		await empty('name', 'number', 'month', 'year', 'csc');
		await press(menu('menu-icon'));
		await expect(items).toHaveCount(1);
		await expect(items).toContainText('Visa');
		await expect(items).toContainText('•••• 1111');
		await expect(items).not.toContainText('4111 1111');
		await press(items.first());
		await expect(value('number')).toHaveValue('4111111111111111');
		await expect(value('name')).toHaveValue('Ann Example');
		await expect(value('month')).toHaveValue('03');
		await expect(value('year')).toHaveValue('2027');
		await expect(value('csc')).toHaveValue('123');
		await empty('trap-number', 'trap-csc');

		// Only one card field: the shortcut opens the list (never a card
		// without a pick), and the card goes into that field only.
		await page.goto(https('shop.test', 'single.html'));
		await expect
			.poll(() => found(worker, page.url()))
			.toEqual({ 'shop.test': ['card'] });
		await shortcut(worker, page.url());
		await expect(items).toHaveCount(1);
		await page.waitForTimeout(500);
		await empty('cardnumber', 'note');
		await press(items.first());
		await expect(value('cardnumber')).toHaveValue('4111111111111111');
		await empty('note');
		// The card's id, as the shop's frame is offered it.
		const top = await forged(worker, page.url(), {
			type: 'wirevault:candidates',
			kind: 'card',
		});
		const visa = (top['shop.test'] as { candidates: { id: string }[] })
			.candidates[0].id;

		// The page moves the focus into its card form on the shortcut's
		// keys: the list opens there, nothing goes in until the pick.
		await page.goto(https('shop.test', 'focustrap.html'));
		await expect
			.poll(() => found(worker, page.url()))
			.toEqual({ 'shop.test': ['login', 'card'] });
		await value('user').click();
		await page.keyboard.down('Control');
		await page.keyboard.down('Shift');
		await expect(value('number')).toBeFocused();
		await shortcut(worker, page.url());
		await page.keyboard.up('Shift');
		await page.keyboard.up('Control');
		await expect(items).toHaveCount(1);
		await page.waitForTimeout(500);
		await empty('number', 'csc', 'user');
		await press(items.first());
		await expect(value('number')).toHaveValue('4111111111111111');
		await expect(value('csc')).toHaveValue('123');

		// A card form in a frame of the shop's own site: filled through the
		// frame's own overlay.
		await page.goto(https('shop.test', 'ownframe.html'));
		await expect
			.poll(() => found(worker, page.url()))
			.toEqual({ 'shop.test': [], 'pay.shop.test': ['card'] });
		const own = page.frameLocator('#frame');
		const ownMenu = (id: string) =>
			own.locator(`wirevault-menu [data-testid="${id}"]`);
		await own.locator('#number').click();
		await ownMenu('menu-icon').waitFor();
		await page.waitForTimeout(350);
		await ownMenu('menu-icon').click();
		await ownMenu('menu-item').waitFor();
		await page.waitForTimeout(350);
		await ownMenu('menu-item').click();
		await expect(own.locator('#number')).toHaveValue('4111111111111111');
		await expect(own.locator('#csc')).toHaveValue('123');

		// The same https frame under an http page of the shop: the list
		// stays empty, nothing goes in.
		await page.goto(
			`${http('shop.test', 'ownframe.html')}?tls=${tls.port}`
		);
		await expect
			.poll(() => found(worker, page.url()))
			.toEqual({ 'shop.test': [], 'pay.shop.test': ['card'] });
		await own.locator('#number').click();
		await ownMenu('menu-icon').waitFor();
		await page.waitForTimeout(350);
		await ownMenu('menu-icon').click();
		await expect(ownMenu('menu-empty')).toBeVisible();
		await expect(ownMenu('menu-item')).toHaveCount(0);
		await shortcut(worker, page.url());
		await page.waitForTimeout(1000);
		await expect(own.locator('#number')).toHaveValue('');
		await expect(own.locator('#csc')).toHaveValue('');

		// A card form in a foreign frame: no icon, nothing offered or
		// filled, even when the frame's script asks for the card by id;
		// the shop's own frame would get it.
		const fill = {
			type: 'wirevault:fill',
			kind: 'card',
			id: visa,
			slots: ['ccName', 'ccNumber', 'ccExp', 'ccCsc'],
		};
		await page.goto(https('shop.test', 'cardframe.html'));
		await expect
			.poll(() => found(worker, page.url()))
			.toEqual({ 'shop.test': [], 'pay.test': ['card'] });
		const frame = page.frameLocator('#frame');
		await frame.locator('#number').click();
		await page.waitForTimeout(1000);
		await expect(
			frame.locator('wirevault-menu [data-testid="menu-icon"]')
		).toHaveCount(0);
		await shortcut(worker, page.url());
		await page.waitForTimeout(1000);
		await expect(frame.locator('#number')).toHaveValue('');
		expect(await forged(worker, page.url(), fill)).toEqual({
			'shop.test': {
				ccName: 'Ann Example',
				ccNumber: '4111 1111 1111 1111',
				ccExp: '2027-03',
				ccCsc: '123',
			},
			'pay.test': {},
		});
		expect(
			await forged(worker, page.url(), {
				type: 'wirevault:candidates',
				kind: 'card',
			})
		).toMatchObject({ 'pay.test': { state: 'unlocked', candidates: [] } });

		// The same card form over http: not offered (no form, no icon, no
		// shortcut), and the background refuses the card to a forged ask.
		await page.goto(http('shop.test', 'card.html'));
		await expect
			.poll(() => found(worker, page.url()))
			.toEqual({ 'shop.test': [] });
		await value('number').click();
		await shortcut(worker, page.url());
		await page.waitForTimeout(1000);
		await expect(menu('menu-icon')).toHaveCount(0);
		await empty('name', 'number', 'month', 'year', 'csc');
		expect(await forged(worker, page.url(), fill)).toEqual({
			'shop.test': {},
		});
		expect(
			await forged(worker, page.url(), {
				type: 'wirevault:candidates',
				kind: 'card',
			})
		).toEqual({ 'shop.test': { state: 'unlocked', candidates: [] } });

		// An address over http: offered, but filled only after the
		// question; the hidden street stays empty.
		await page.goto(http('shop.test', 'address.html'));
		await value('given').click();
		await press(menu('menu-icon'));
		await expect(items).toHaveCount(1);
		await expect(items).toContainText('Ann Example');
		await press(items.first());
		await expect(menu('menu-downgrade')).toContainText('http');
		await empty('given', 'street');
		await press(menu('menu-confirm'));
		await expect(value('given')).toHaveValue('Ann');
		await expect(value('family')).toHaveValue('Example');
		await expect(value('street')).toHaveValue('Hauptstraße 1');
		await expect(value('zip')).toHaveValue('10115');
		await expect(value('city')).toHaveValue('Berlin');
		await expect(value('country')).toHaveValue('DE');
		await expect(value('email')).toHaveValue('ann@example.test');
		await empty('trap-street');

		// Over https without the question.
		await page.goto(https('shop.test', 'address.html'));
		await value('given').click();
		await press(menu('menu-icon'));
		await press(items.first());
		await expect(value('city')).toHaveValue('Berlin');
		await expect(menu('menu-downgrade')).toHaveCount(0);
		expect(errors).toEqual([]);
	} finally {
		await context.close();
		await plain.close();
		await tls.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
