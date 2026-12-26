import { execFileSync } from 'node:child_process';
import { text as streamText } from 'node:stream/consumers';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase, dumpAllRows } from './database';
import {
	GUEST,
	allMembersKey,
	quietStart,
	begin,
	boardShot,
	createOrg,
	invite,
	join,
	link,
	newItem,
	openOrg,
	row,
	save,
	share,
	shot,
	test,
	watchCsp,
} from './helpers';

// An org collection filled by a member with write access and seen by one with
// read access, kept through a vault rotation; a personal collection across
// the private vault and the org vault; the org's export block for members.
const THIRD = 'third@example.test';
const ORG = 'Coll-Org-Marker';
const VAULT = 'Coll-Vault-Marker';
const COLLECTION = 'Kunde Müller';
const MIX = 'Mix-Collection-Marker';
const ORG_ITEM = 'Coll-Org-Item-Marker';
const OWN_ITEM = 'Coll-Own-Item-Marker';
const OTHER_ITEM = 'Coll-Other-Item-Marker';

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

let contexts: BrowserContext[] = [];
// A owns the org, B may write the org vault, C may read it.
let a: Page;
let b: Page;
let c: Page;
let orgId = '';
let vaultId = '';
let itemId = '';
const csp: string[] = [];

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	const pages: Page[] = [];
	for (let i = 0; i < 3; i++) {
		const context = await browser.newContext();
		contexts.push(context);
		const page = await context.newPage();
		await watchCsp(page, csp);
		pages.push(page);
	}
	[a, b, c] = pages;
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	for (const context of contexts) await context.close();
	contexts = [];
});

type SyncBody = {
	vaults: {
		id: string;
		orgId: string | null;
		data: boolean;
		keyVersion: number;
		keyStale: boolean;
		rotating: unknown;
	}[];
	items: { id: string; vaultId: string }[];
	orgMetas: { itemId: string; itemKeyVersion: number }[];
};
const sync = async (page: Page) =>
	(await (await page.request.get('/api/v1/sync')).json()) as SyncBody;

const vaultButton = (page: Page) =>
	page.getByTestId(`group-${orgId}`).getByRole('button', { name: VAULT });
const collectionButton = (page: Page, scope: string, name: string) =>
	page.getByTestId(`collections-${scope}`).getByRole('button', { name });
const assign = (page: Page, name: string) =>
	page.getByTestId('item-collections').getByRole('button', { name });

async function newCollection(page: Page, scope: string, name: string) {
	await page.getByTestId(`collection-new-${scope}`).click();
	await page.getByTestId('collection-name').fill(name);
	await page.getByTestId('collection-submit').click();
	await expect(collectionButton(page, scope, name)).toBeVisible();
}
// The assignment lives in a dialog behind the "more" menu of the entry.
async function openAssign(page: Page) {
	await page.getByTestId('item-more').click();
	await page.getByRole('menuitem', { name: 'Assign to collection' }).click();
}
async function toggle(page: Page, title: string, collection: string) {
	await row(page, title).click();
	await openAssign(page);
	await assign(page, collection).click();
	await expect(assign(page, collection)).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await page.keyboard.press('Escape');
}

test('A creates the organisation, B and C join and hold the all-members team key', async () => {
	orgId = await createOrg(a, ORG);
	await join(b, await invite(a, GUEST), GUEST);
	await join(c, await invite(a, THIRD), THIRD);
	await allMembersKey(a, ORG);
	await allMembersKey(b, ORG, a);
	await allMembersKey(c, ORG, a);
});

test('A creates the org collection and an org vault: B may write, C may read', async () => {
	await newCollection(a, orgId, COLLECTION);
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT);
	await a.getByTestId('vault-submit').click();
	await vaultButton(a).click();
	await share(a, GUEST, 'write');
	await share(a, THIRD, 'read');
	vaultId = (await sync(a)).vaults.find(
		(v) => v.orgId === orgId && !v.data
	)!.id;
});

test('B assigns an org item to the collection; C sees it there', async () => {
	await begin(b);
	await vaultButton(b).click();
	await newItem(b, 'note', ORG_ITEM);
	await save(b);
	await toggle(b, ORG_ITEM, COLLECTION);
	await shot(b, 'collection-assign');
	await openAssign(b);
	await boardShot(b, 'Collection');
	await b.keyboard.press('Escape');
	itemId = (await sync(b)).items.find((i) => i.vaultId === vaultId)!.id;

	await begin(c);
	await collectionButton(c, orgId, COLLECTION).click();
	await expect(row(c, ORG_ITEM)).toBeVisible();
	// Read access: the assignment shows, but cannot be changed.
	await row(c, ORG_ITEM).click();
	await openAssign(c);
	await expect(
		c.getByTestId('item-collections').getByText(COLLECTION)
	).toBeVisible();
	await expect(assign(c, COLLECTION)).toHaveCount(0);
	await shot(c, 'collection-read');
	await c.keyboard.press('Escape');
});

test('after a rotation of the vault the assignment is still there', async () => {
	const before = (await sync(a)).orgMetas.find((m) => m.itemId === itemId)!;
	expect(before).toBeTruthy();

	// Taking C's access away makes the key stale; A's client rotates it
	// after its next sync.
	await begin(a);
	await vaultButton(a).click();
	await a.getByTestId('vault-share').click();
	await a
		.getByRole('dialog')
		.locator('li', { hasText: THIRD })
		.getByTestId('grant-remove')
		.click();
	// C's row offers "Add" again once the grant is gone.
	await expect(
		a
			.getByRole('dialog')
			.locator('li', { hasText: THIRD })
			.getByRole('button', { name: 'Add' })
	).toBeVisible();
	await a.keyboard.press('Escape');
	await begin(a);
	await expect
		.poll(
			async () => {
				const s = await sync(a);
				const v = s.vaults.find((x) => x.id === vaultId)!;
				const meta = s.orgMetas.find((m) => m.itemId === itemId);
				return (
					v.keyVersion > 1 &&
					!v.keyStale &&
					v.rotating === null &&
					!!meta &&
					meta.itemKeyVersion > before.itemKeyVersion
				);
			},
			{ timeout: 90_000 }
		)
		.toBe(true);

	await vaultButton(a).click();
	await share(a, THIRD, 'read');
	for (const page of [b, c]) {
		await begin(page);
		await collectionButton(page, orgId, COLLECTION).click();
		await expect(row(page, ORG_ITEM)).toBeVisible();
	}
});

test('a personal collection holds items of the private vault and of the org vault', async () => {
	await begin(b);
	await newItem(b, 'note', OWN_ITEM);
	await save(b);
	await newItem(b, 'note', OTHER_ITEM);
	await save(b);
	await newCollection(b, 'user', MIX);
	await link(b, 'All items').click();
	await toggle(b, OWN_ITEM, MIX);
	await toggle(b, ORG_ITEM, MIX);

	await begin(b);
	await collectionButton(b, 'user', MIX).click();
	await expect(row(b, OWN_ITEM)).toBeVisible();
	await expect(row(b, ORG_ITEM)).toBeVisible();
	await expect(row(b, OTHER_ITEM)).toHaveCount(0);
	await shot(b, 'collection-personal');
	// The personal collection is B's alone.
	await begin(c);
	await expect(c.getByRole('button', { name: MIX })).toHaveCount(0);
});

test('with exports blocked, a member cannot pick the org vault and the CSV holds only own items', async () => {
	await openOrg(a, ORG, 'Policies');
	await a.getByText('Members may export org vaults').click();
	await expect(
		a.getByRole('switch', { name: 'Members may export org vaults' })
	).not.toBeChecked();

	await begin(b);
	await link(b, 'Export and import').click();
	await expect(b.getByRole('checkbox', { name: VAULT })).toBeDisabled();
	await expect(b.getByRole('checkbox', { name: VAULT })).not.toBeChecked();
	await expect(b.getByTestId('export-panel')).toContainText(
		'Your organisation does not let members export its vaults.'
	);
	await shot(b, 'export-blocked');
	await b.getByTestId('export-csv').click();
	await b.getByText('I understand that the file is not encrypted').click();
	const [file] = await Promise.all([
		b.waitForEvent('download'),
		b.getByTestId('csv-confirm').click(),
	]);
	const csv = await streamText(await file.createReadStream());
	expect(csv).toContain(OWN_ITEM);
	expect(csv).not.toContain(ORG_ITEM);

	// The owner still exports the org vault.
	await begin(a);
	await link(a, 'Export and import').click();
	await expect(a.getByRole('checkbox', { name: VAULT })).toBeEnabled();
	await expect(a.getByRole('checkbox', { name: VAULT })).toBeChecked();
});

test('zero knowledge: no collection name reaches the database', async () => {
	const dump = await dumpAllRows();
	for (const marker of [COLLECTION, MIX, ORG_ITEM, OWN_ITEM, OTHER_ITEM])
		expect(dump).not.toContain(marker);
});
