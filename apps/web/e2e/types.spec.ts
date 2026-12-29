import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase, dumpAllRows } from './database';
import {
	GUEST,
	allMembersKey,
	quietStart,
	begin,
	createOrg,
	invite,
	join,
	newItemOfType,
	openOrg,
	row,
	save,
	share,
	shot,
	test,
	watchCsp,
	openPage,
} from './helpers';

// An org template (custom item type) with a required field, used by a member
// in an org vault and changed later by the admin; a personal type in the
// private vault. Both accounts run through the real server.
const ORG = 'Types-Org-Marker';
const VAULT = 'Types-Vault-Marker';
const TYPE = 'Router-Type-Marker';
const ITEM = 'Router-Item-Marker';
const HOST = 'router-host-marker.example';
const PERSONAL = 'Personal-Type-Marker';
const PERSONAL_ITEM = 'Personal-Item-Marker';
const COPIED = 'Copied-Item-Marker';
const SERIAL = 'serial-value-marker';

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let aContext: BrowserContext;
let a: Page;
let bContext: BrowserContext;
let b: Page;
let orgId = '';
const csp: string[] = [];

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	aContext = await browser.newContext();
	a = await aContext.newPage();
	bContext = await browser.newContext();
	b = await bContext.newPage();
	await watchCsp(a, csp);
	await watchCsp(b, csp);
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	await aContext.close();
	await bContext.close();
});

const editor = (page: Page) => page.getByTestId('template-editor');
// A new template field: its id is made by the client, so the last one.
async function addTemplateField(page: Page, label: string, required = false) {
	await editor(page).getByTestId('add-field-main').click();
	await editor(page)
		.getByTestId(/^field-label-/)
		.last()
		.fill(label);
	if (required)
		await editor(page)
			.getByText('Required', { exact: true })
			.last()
			.click();
}
const templateRow = (page: Page, name: string) =>
	page.getByTestId('template-list').locator('li', { hasText: name });

test('A creates the organisation, B joins and both hold the all-members team key', async () => {
	orgId = await createOrg(a, ORG);
	await join(b, await invite(a, GUEST), GUEST);
	await allMembersKey(a, ORG);
	await allMembersKey(b, ORG, a);
});

test('A creates an org template with a required field and an org vault B may write to', async () => {
	await openOrg(a, ORG, 'Templates');
	await a.getByTestId('template-new').click();
	await editor(a).getByTestId('template-name').fill(TYPE);
	await editor(a).getByTestId('template-icon').selectOption('server');
	await addTemplateField(a, 'Host', true);
	await shot(a, 'template-editor');
	await editor(a).getByTestId('template-save').click();
	await expect(templateRow(a, TYPE)).toBeVisible();

	await begin(a);
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT);
	await a.getByTestId('vault-submit').click();
	await a
		.getByTestId(`group-${orgId}`)
		.getByRole('button', { name: VAULT })
		.click();
	await share(a, GUEST, 'write');
});

test('B creates an item of the org type: saving without the required field fails, with it succeeds', async () => {
	await begin(b);
	await b
		.getByTestId(`group-${orgId}`)
		.getByRole('button', { name: VAULT })
		.click();
	// An org type is offered under its org's heading.
	await newItemOfType(b, TYPE, ITEM);
	await b.getByTestId('save').click();
	await expect(b.getByTestId('form-error')).toContainText(
		'Fill in the required fields: Host'
	);
	await expect(b.getByTestId(/^missing-/)).toBeVisible();
	await expect(b.getByTestId('item-editor')).toBeVisible();
	await shot(b, 'type-required');

	await b.getByLabel('Host', { exact: true }).fill(HOST);
	await save(b);
	await expect(b.getByTestId('item-detail')).toContainText(TYPE);
	await expect(b.getByTestId('item-detail')).toContainText(HOST);
});

test('A adds a field to the template: after a reload B sees it empty and the old value stays', async () => {
	await openOrg(a, ORG, 'Templates');
	await templateRow(a, TYPE).getByRole('button', { name: 'Edit' }).click();
	await addTemplateField(a, 'Port');
	await editor(a).getByTestId('template-save').click();
	await expect(editor(a)).toHaveCount(0);

	await begin(b);
	await row(b, ITEM).click();
	await expect(b.getByTestId('item-detail')).toContainText(HOST);
	await b.getByTestId('edit').click();
	await expect(b.getByLabel('Port', { exact: true })).toHaveValue('');
	await expect(b.getByLabel('Host', { exact: true })).toHaveValue(HOST);
	await shot(b, 'type-new-field');
	await b.getByTestId('cancel').click();
	await expect(b.getByTestId('item-detail')).toBeVisible();
});

test('"Create a type" goes to the owner of the vault: its org or the own settings', async () => {
	const chooserIn = async (page: Page, vault: string) => {
		await begin(page);
		await page
			.getByTestId(/^group-/)
			.getByRole('button', { name: vault })
			.first()
			.click();
		await page.getByTestId('new-item').click();
		await expect(page.getByTestId('type-chooser')).toBeVisible();
	};
	await chooserIn(a, VAULT);
	await a
		.getByRole('button', { name: `Create a template for ${ORG}` })
		.click();
	await expect(a).toHaveURL(new RegExp(`/orgs/${orgId}\\?tab=types`));
	await expect(editor(a)).toBeVisible();
	await editor(a).getByRole('button', { name: 'Cancel' }).click();
	await expect(templateRow(a, TYPE)).toBeVisible();

	// A member cannot change the org's templates.
	await chooserIn(b, VAULT);
	await expect(b.getByTestId('chooser-create')).toHaveCount(0);
	await b.keyboard.press('Escape');

	await a.getByTestId('group-private').getByRole('button').first().click();
	await a.getByTestId('new-item').click();
	await a.getByRole('button', { name: 'Create a type' }).click();
	await expect(a).toHaveURL(/\/settings\?tab=types/);
	await expect(editor(a)).toBeVisible();
	await editor(a).getByRole('button', { name: 'Cancel' }).click();
	await a.getByRole('link', { name: `Templates of ${ORG}` }).click();
	await expect(templateRow(a, TYPE)).toBeVisible();
});

test('a personal type works in the private vault', async () => {
	await openPage(b, 'Settings');
	await b.getByRole('link', { name: 'Custom types' }).click();
	await b.getByTestId('template-new').click();
	await editor(b).getByTestId('template-name').fill(PERSONAL);
	await addTemplateField(b, 'Serial');
	await editor(b).getByTestId('template-save').click();
	await expect(templateRow(b, PERSONAL)).toBeVisible();

	// The list starts at all items: new items go to the private vault.
	await begin(b);
	await newItemOfType(b, PERSONAL, PERSONAL_ITEM);
	await b.getByLabel('Serial', { exact: true }).fill(SERIAL);
	await save(b);
	await expect(b.getByTestId('item-detail')).toContainText(PERSONAL);
	await expect(b.getByTestId('item-detail')).toContainText(SERIAL);

	// Its menu leads to the editor of its type.
	await b.getByTestId('item-more').click();
	await b.getByRole('menuitem', { name: 'Edit entry template' }).click();
	await expect(b).toHaveURL(/\/settings\?tab=types/);
	await expect(editor(b).getByTestId('template-name')).toHaveValue(PERSONAL);
	await editor(b).getByRole('button', { name: 'Cancel' }).click();
	await expect(templateRow(b, PERSONAL)).toBeVisible();

	// A does not see B's personal type.
	await begin(a);
	await a.getByTestId('new-item').click();
	await expect(a.getByTestId('type-chooser')).toBeVisible();
	await expect(
		a.getByTestId('type-chooser').getByRole('button', { name: PERSONAL })
	).toHaveCount(0);
	await a.keyboard.press('Escape');
});

test('a built-in type is copied to an own one, and an item keeps its values with it', async () => {
	await begin(b);
	await newItemOfType(b, 'Server', COPIED);
	await b.getByLabel('Host', { exact: true }).fill(HOST);
	await save(b);
	await b.getByTestId('item-more').click();
	await b
		.getByRole('menuitem', { name: 'Create a template from this type' })
		.click();
	await expect(editor(b).getByTestId('template-name')).toHaveValue(
		'Server (custom)'
	);
	await editor(b).getByTestId('template-save').click();
	await expect(templateRow(b, 'Server (custom)')).toBeVisible();

	// The item is still a server until its type is changed.
	await begin(b);
	await row(b, COPIED).click();
	await b.getByTestId('edit').click();
	await b
		.getByTestId('change-type')
		.selectOption({ label: 'Server (custom)' });
	await save(b);
	await expect(b.getByTestId('item-detail')).toContainText('Server (custom)');
	await expect(b.getByTestId('item-detail')).toContainText(HOST);
});

test('zero knowledge: no type name or value reaches the database', async () => {
	const dump = await dumpAllRows();
	for (const marker of [TYPE, ITEM, HOST, PERSONAL, PERSONAL_ITEM, SERIAL])
		expect(dump).not.toContain(marker);
});
