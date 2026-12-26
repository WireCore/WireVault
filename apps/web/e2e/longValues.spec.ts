import { execFileSync } from 'node:child_process';
import { expect, type Locator, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	ADMIN,
	MASTER_PASSWORD,
	begin,
	list,
	newItem,
	quietStart,
	readCodesAndContinue,
	row,
	save,
	setMasterPassword,
	submitCredentials,
	test,
} from './helpers';

// Long values: a title of 200 characters without a space, 20 organisations
// and 50 vaults with long names. The screens lay them out inside their
// boxes (checked on the boxes, not on classes) and nothing gets wider than
// the window, at 1440 and at 360 px.
const LONG_TITLE = `Long${'x'.repeat(196)}`;
const long = (kind: string, n: number) =>
	`${kind}-${String(n).padStart(2, '0')}-${'Langername'.repeat(8)}`;
const ORGS = Array.from({ length: 20 }, (_, i) => long('Org', i + 1));
// One vault in each organisation, the rest private: 50 in all.
const PRIVATE_VAULTS = Array.from({ length: 30 }, (_, i) =>
	long('Tresor', i + 1)
);

test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

let page: Page;

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	page = await (await browser.newContext()).newPage();
});
test.afterAll(() => page.context().close());

// Nothing is wider than the window, once the layout has caught up with the
// window's size; the offenders in the message of a failure.
const fits = () =>
	expect
		.poll(() =>
			page.evaluate(() =>
				[...document.querySelectorAll('body *')]
					.filter(
						(e) =>
							e.getBoundingClientRect().right >
								window.innerWidth + 1 &&
							// Clipped by a scroller of its own, not an overflow.
							!e.parentElement?.closest('.overflow-x-auto')
					)
					.map((e) => e.tagName)
			)
		)
		.toEqual([]);

// `inner` lies within `outer` from left to right.
const inside = (inner: Locator, outer: Locator) =>
	expect
		.poll(async () => {
			const [a, b] = [
				await inner.boundingBox(),
				await outer.boundingBox(),
			];
			return (
				!!a &&
				!!b &&
				a.x >= b.x - 0.5 &&
				a.x + a.width <= b.x + b.width + 0.5
			);
		})
		.toBe(true);

// The text is cut inside its box with an ellipsis (the board's single line),
// not run out of it.
const cut = (target: Locator) =>
	expect
		.poll(() =>
			target.evaluate(
				(e) =>
					e.scrollWidth > e.clientWidth &&
					getComputedStyle(e).textOverflow === 'ellipsis' &&
					getComputedStyle(e).overflowX === 'hidden'
			)
		)
		.toBe(true);

// The shown sidebar's vault buttons (not its "new vault" buttons; at 360 px
// those of the drawer, not of the hidden sidebar).
const vaultButtons = () =>
	page.locator('[data-testid^="vault-"][aria-pressed]:visible');

// The box of the nearest ancestor that scrolls (the sidebar's scroller).
async function scrollerOf(target: Locator) {
	return target.evaluate((e) => {
		let p = e.parentElement;
		while (p && !/auto|scroll/.test(getComputedStyle(p).overflowY))
			p = p.parentElement;
		const r = (p ?? document.body).getBoundingClientRect();
		return { left: r.left, right: r.right };
	});
}

test('seed: an account with the long title, 20 organisations and 50 vaults', async () => {
	await page.goto('/');
	await expect(page).toHaveURL(/\/setup$/);
	await submitCredentials(page, ADMIN, 'Create account');
	await setMasterPassword(page, MASTER_PASSWORD);
	await readCodesAndContinue(page);
	await newItem(page, 'login', LONG_TITLE);
	await page.getByTestId('value-username').fill(`user-${'y'.repeat(120)}`);
	await save(page);

	// Through the app's own stores, as the dialogs call them: the same
	// crypto, a fraction of the clicks.
	await page.evaluate(
		async ({ orgNames, vaultNames }) => {
			type Stores = {
				_s: Map<string, Record<string, (...a: unknown[]) => unknown>>;
			};
			const host = document.querySelector('#app') as unknown as {
				__vue_app__: {
					config: { globalProperties: { $pinia: Stores } };
				};
			};
			const stores = host.__vue_app__.config.globalProperties.$pinia._s;
			const orgs = stores.get('orgs')!;
			const items = stores.get('items')!;
			const made: [string, string][] = [];
			for (const name of orgNames)
				made.push([name, (await orgs.createOrg(name)) as string]);
			await items.load();
			for (const [name, id] of made)
				await items.createVault(`${name}-Tresor`, id);
			for (const name of vaultNames) await items.createVault(name);
		},
		{ orgNames: ORGS, vaultNames: PRIVATE_VAULTS }
	);
	await begin(page);
	await expect(vaultButtons()).toHaveCount(51);
});

for (const width of [1440, 360]) {
	test(`the vault at ${width} px: list, detail and sidebar keep the long values inside`, async () => {
		await page.setViewportSize({ width, height: 900 });
		await begin(page);
		await fits();
		const title = row(page, LONG_TITLE);
		await inside(title, list(page));
		await title.click();
		const detail = page.getByTestId('item-detail');
		const heading = detail.locator('h2');
		await expect(heading).toHaveText(LONG_TITLE);
		await expect(heading).toHaveAttribute('title', LONG_TITLE);
		await inside(heading, detail);
		await cut(heading);
		// The title leaves room for the item's actions.
		await inside(detail.getByTestId('edit'), detail);
		await fits();

		// The sidebar (a drawer at 360 px) lists every vault, each inside it,
		// down to the last one.
		if (width === 360)
			await page.getByRole('button', { name: 'Open navigation' }).click();
		const vaults = vaultButtons();
		await expect(vaults).toHaveCount(51);
		const last = vaults.last();
		await last.scrollIntoViewIfNeeded();
		await expect(last).toBeInViewport();
		const scroller = await scrollerOf(last);
		for (const vault of await vaults.all()) {
			const box = (await vault.boundingBox())!;
			expect(box.x).toBeGreaterThanOrEqual(scroller.left - 0.5);
			expect(box.x + box.width).toBeLessThanOrEqual(scroller.right + 0.5);
		}
		await fits();
		if (width === 360) await page.keyboard.press('Escape');
	});

	test(`the organisations at ${width} px: 20 long names inside the list`, async () => {
		await page.setViewportSize({ width, height: 900 });
		await begin(page);
		if (width === 360)
			await page.getByRole('button', { name: 'Open navigation' }).click();
		await page.getByRole('link', { name: 'Organisations' }).click();
		await expect(page).toHaveURL(/\/orgs$/);
		const rows = page.locator(
			'[data-testid^="org-"]:not([data-testid="org-new"])'
		);
		await expect(rows).toHaveCount(20);
		for (const r of await rows.all()) {
			const box = (await r.boundingBox())!;
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(width);
		}
		await fits();
	});
}
