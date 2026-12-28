import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { h } from 'vue';
import {
	createMemoryHistory,
	createRouter,
	RouterView,
	type Router,
} from 'vue-router';
import type {
	ExportPayloadJs,
	ItemJs,
	VaultFoldersJs,
} from '@wirevault/core-wasm';
import type {
	HistoryEntryDto,
	ImportItem,
} from '@wirevault/client/lib/vaultApi';
import { de, en } from '../../locales';

const MIB = 1024 * 1024;
const crypto = vi.hoisted(() => ({
	deriveUserDataKey: vi.fn(),
	newSymmetricKey: vi.fn(),
	unwrapVaultKey: vi.fn(),
	openVaultName: vi.fn(),
	openItemKey: vi.fn(),
	openItem: vi.fn(),
	sealItemKey: vi.fn(),
	sealItem:
		vi.fn<
			(
				key: number,
				id: string,
				v: number,
				item: ItemJs
			) => Promise<string>
		>(),
	sealItemOrgMeta: vi.fn(),
	openVaultFolders: vi.fn(),
	sealVaultFolders:
		vi.fn<
			(
				key: number,
				vaultId: string,
				version: number,
				tree: VaultFoldersJs
			) => Promise<string>
		>(),
	sealUserData: vi.fn(),
	openUserData: vi.fn(),
	releaseKey: vi.fn(),
	exportSshKey: vi.fn(),
	unwrapMembershipKey: vi.fn(),
	publicKeyOf: vi.fn(),
}));
// The export files are made in the disposable worker, too.
const importApi = vi.hoisted(() => ({
	detectImport: vi.fn(),
	importFile: vi.fn(),
	previewCsv: vi.fn(),
	sealExport:
		vi.fn<(pw: string, payload: ExportPayloadJs) => Promise<string>>(),
	exportCsv: vi.fn<(payload: ExportPayloadJs) => Promise<string>>(),
}));
const audit = vi.hoisted(() => ({ at: [] as number[], report: vi.fn() }));
const terminate = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({
	sync: vi.fn(),
	putFolders: vi.fn(),
	importItems:
		vi.fn<(vaultId: string, items: ImportItem[]) => Promise<unknown>>(),
	vaultHistory:
		vi.fn<
			(
				vaultId: string,
				after?: string
			) => Promise<{ entries: HistoryEntryDto[]; next: string | null }>
		>(),
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: crypto,
	openImportSession: () => ({ api: importApi, terminate }),
}));
vi.mock('@wirevault/client/lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('@wirevault/client/lib/auditApi', () => ({
	reportExport: audit.report,
}));
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/stores/vault', async () => {
	const { defineStore } = await import('pinia');
	const { ref } = await import('vue');
	return {
		useVaultStore: defineStore('vault', () => ({
			status: ref('unlocked'),
			unlockedKeys: () => ({ handle: 1, publicKey: new Uint8Array(32) }),
			sealed: ref([]),
			withProof: <T>(action: () => Promise<T>) => action(),
		})),
	};
});
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));

import { FileUpload } from '@wirecore/wirelayer-vue';
import ExportPanel from './ExportPanel.vue';
import { exportCsvFile, exportEncrypted } from '../../lib/transfer';
import ImportWizard from './ImportWizard.vue';
import FieldView from '../vault/FieldView.vue';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

const STRONG = 'Zebra-Quilt-Ocean-Lamp-Rocket-42';
const login = (title: string): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title,
	sections: [{ id: 'main', label: null, fields: [] }],
});
const dto = (id: string, extra: object = {}) => ({
	id,
	vaultId: 'v1',
	itemKey: 'ik-' + id,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: 'data-' + id,
	revision: 1,
	deletedAt: null,
	purgedAt: null,
	updatedAt: '2026-01-01T00:00:00Z',
	...extra,
});

let items: ReturnType<typeof useItemsStore>;
let mounted: VueWrapper | undefined;
let downloads: { name: string; blob: Blob; revoked: boolean }[];

beforeEach(async () => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	let handle = 100;
	crypto.deriveUserDataKey.mockResolvedValue(50);
	crypto.newSymmetricKey.mockImplementation(async () => ++handle);
	crypto.unwrapVaultKey.mockResolvedValue(60);
	crypto.openVaultName.mockResolvedValue('Private');
	crypto.openItemKey.mockImplementation(async () => ++handle);
	crypto.openItem.mockImplementation(async (_k, env: string) =>
		login(env === 'data-a' ? 'Alpha' : env)
	);
	crypto.sealItem.mockImplementation(
		async (_k, id: string) => 'sealed:' + id
	);
	crypto.sealItemKey.mockResolvedValue('wv1.xc20p.k.k');
	crypto.sealUserData.mockResolvedValue('meta');
	crypto.openUserData.mockImplementation(async (_k, kind: string) =>
		kind === 'folder'
			? 'Work'
			: { folderId: 'f1', tags: ['t'], favorite: true, lastUsedAt: null }
	);
	crypto.releaseKey.mockResolvedValue(undefined);
	importApi.sealExport.mockResolvedValue('SEALED');
	importApi.exportCsv.mockResolvedValue('csv,data');
	crypto.sealItemOrgMeta.mockResolvedValue('place');
	crypto.sealVaultFolders.mockResolvedValue('tree');
	api.putFolders.mockResolvedValue({ revision: 1 });
	api.importItems.mockResolvedValue({ imported: 0 });
	api.vaultHistory.mockResolvedValue({ entries: [], next: null });
	api.sync.mockResolvedValue({
		vaults: [
			{
				id: 'v1',
				name: 'n',
				keyVersion: 1,
				revision: 1,
				role: 'manage',
				grant: { envelope: 'g', keyVersion: 1 },
				travelSafe: false,
				approvalRequired: false,
				orgId: null,
				via: 'user',
				keyStale: false,
			},
		],
		items: [dto('a'), dto('b', { deletedAt: '2026-02-01T00:00:00Z' })],
		folders: [
			{
				id: 'f1',
				parentId: null,
				name: 'enc',
				revision: 1,
				deletedAt: null,
			},
		],
		metas: [{ itemId: 'a', data: 'm', revision: 1 }],
		orgMetas: [],
		orgs: [],
	});
	items = useItemsStore();
	await items.load();

	downloads = [];
	audit.at = [];
	audit.report.mockImplementation(async () => {
		audit.at.push(downloads.length);
	});
	let n = 0;
	const blobs = new Map<string, Blob>();
	URL.createObjectURL = vi.fn((blob: Blob) => {
		const url = 'blob:' + n++;
		blobs.set(url, blob);
		return url;
	});
	URL.revokeObjectURL = vi.fn((url: string) => {
		const d = downloads.find((d) => d.blob === blobs.get(url));
		if (d) d.revoked = true;
	});
	vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
		this: HTMLAnchorElement
	) {
		downloads.push({
			name: this.download,
			blob: blobs.get(this.href)!,
			revoked: false,
		});
	});
});
afterEach(() => {
	mounted?.unmount();
	mounted = undefined;
	document.body.innerHTML = '';
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const i18nPlugin = (locale = 'en') =>
	createI18n({ legacy: false, locale, messages: { en, de } });
function mountIt(component: object, props: object = {}, locale = 'en') {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [{ path: '/', component: { template: '<div />' } }],
	});
	mounted = mount(component, {
		attachTo: document.body,
		props,
		global: { plugins: [router, i18nPlugin(locale)] },
	});
	return mounted;
}
const q = <T extends Element = HTMLElement>(sel: string) =>
	document.body.querySelector<T>(sel);
const qa = (sel: string) => [
	...document.body.querySelectorAll<HTMLElement>(sel),
];
const type = async (sel: string, value: string) => {
	const input =
		q<HTMLInputElement>(`${sel} input`) ?? q<HTMLInputElement>(sel)!;
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	await flushPromises();
};
const click = async (sel: string) => {
	q(sel)!.click();
	await flushPromises();
};
const text = (sel: string) => q(sel)?.textContent ?? '';

// --- export -------------------------------------------------------------

async function startEncryptedExport(first: string, second: string) {
	const w = mountIt(ExportPanel);
	await type('[data-testid=export-password]', first);
	await type('[data-testid=export-password2]', second);
	await click('[data-testid=export-encrypted]');
	return w;
}

test('encrypted export asks the password twice, checks strength and downloads a .wvx.json', async () => {
	await startEncryptedExport('short', 'short');
	expect(text('[data-testid=export-error]')).toContain(en.transfer.weak);
	await type('[data-testid=export-password]', STRONG);
	await type('[data-testid=export-password2]', STRONG + 'x');
	await click('[data-testid=export-encrypted]');
	expect(text('[data-testid=export-error]')).toContain(en.transfer.mismatch);
	expect(importApi.sealExport).not.toHaveBeenCalled();

	await type('[data-testid=export-password2]', STRONG);
	await click('[data-testid=export-encrypted]');
	// The strength check loads zxcvbn on first use.
	await vi.waitFor(() => expect(downloads).toHaveLength(1));
	expect(importApi.sealExport).toHaveBeenCalledTimes(1);
	expect(importApi.sealExport.mock.calls[0][0]).toBe(STRONG);
	// The plaintext lived only in the disposable worker, which is gone.
	expect(terminate).toHaveBeenCalledOnce();
	expect(downloads).toHaveLength(1);
	expect(downloads[0].name).toMatch(
		/^wirevault-export-\d{4}-\d{2}-\d{2}\.wvx\.json$/
	);
	expect(await downloads[0].blob.text()).toBe('SEALED');
	// Reported once, before the file was offered.
	expect(audit.at).toEqual([0]);
	// The object URL dies after the download started, not before.
	expect(downloads[0].revoked).toBe(false);
	await vi.waitFor(() => expect(downloads[0].revoked).toBe(true), {
		timeout: 3000,
	});
	// The password field is emptied after the export.
	expect(q<HTMLInputElement>('[data-testid=export-password]')!.value).toBe(
		''
	);
});

test('export includes trashed items and decrypted history fetched page by page', async () => {
	api.vaultHistory
		.mockResolvedValueOnce({
			entries: [
				{
					id: 'h2',
					itemId: 'a',
					revision: 2,
					itemKeyVersion: 1,
					schemaVersion: 1,
					data: 'old2',
					createdAt: '2026-01-03T00:00:00Z',
				},
				{
					id: 'h1',
					itemId: 'a',
					revision: 1,
					itemKeyVersion: 1,
					schemaVersion: 1,
					data: 'old1',
					createdAt: '2026-01-02T00:00:00Z',
				},
			],
			next: 'h2',
		})
		.mockResolvedValueOnce({ entries: [], next: null });
	await startEncryptedExport(STRONG, STRONG);
	await vi.waitFor(() => expect(downloads).toHaveLength(1));
	expect(api.vaultHistory.mock.calls.map((c) => c[1])).toEqual([
		undefined,
		'h2',
	]);
	const payload = importApi.sealExport.mock.calls[0][1];
	expect(payload.folders).toEqual([
		{ id: expect.any(String) as string, parentId: null, name: 'Work' },
	]);
	expect(
		payload.items.map((i: { item: ItemJs }) => i.item.title).sort()
	).toEqual(['Alpha', 'data-b']);
	const a = payload.items.find(
		(i: { item: ItemJs }) => i.item.title === 'Alpha'
	);
	expect(a).toMatchObject({
		folderId: payload.folders[0].id,
		tags: ['t'],
		favorite: true,
		trashed: false,
	});
	// Oldest first, opened with the item key of its item.
	expect(a!.history.map((h: { item: ItemJs }) => h.item.title)).toEqual([
		'old1',
		'old2',
	]);
	expect(
		payload.items.find((i: { trashed: boolean }) => i.trashed)
	).toBeTruthy();
	// The plain payload never reaches a log, a URL or storage.
	expect(JSON.stringify(localStorage)).not.toContain('Alpha');
});

test('csv export needs the checkbox in the warning dialog', async () => {
	mountIt(ExportPanel);
	await click('[data-testid=export-csv]');
	const confirmButton = () =>
		q<HTMLButtonElement>('[data-testid=csv-confirm]')!;
	expect(text('[data-testid=csv-warning]')).toContain(en.transfer.csvWarning);
	expect(
		confirmButton().disabled ||
			confirmButton().getAttribute('aria-disabled') === 'true'
	).toBe(true);
	await click('[data-testid=csv-confirm]');
	expect(importApi.exportCsv).not.toHaveBeenCalled();
	await click('[role=dialog] input[type=checkbox]');
	await click('[data-testid=csv-confirm]');
	expect(importApi.exportCsv).toHaveBeenCalledTimes(1);
	await flushPromises();
	expect(terminate).toHaveBeenCalledOnce();
	// No trash, no history in a CSV.
	const payload = importApi.exportCsv.mock.calls[0][0];
	expect(payload.items.map((i: { item: ItemJs }) => i.item.title)).toEqual([
		'Alpha',
	]);
	expect(payload.items[0].history).toEqual([]);
	expect(api.vaultHistory).not.toHaveBeenCalled();
	expect(downloads[0].name).toMatch(
		/^wirevault-export-\d{4}-\d{2}-\d{2}\.csv$/
	);
	expect(await downloads[0].blob.text()).toBe('csv,data');
	expect(audit.at).toEqual([0]);
});

// --- export: vault choice -----------------------------------------------

const b64 = (n: number) =>
	btoa(String.fromCharCode(...new Uint8Array(32).fill(n)));
const org = (role: string, exportAllowed: boolean) => ({
	id: 'o1',
	name: 'Acme',
	slug: 'acme',
	role,
	policy: { adminsSeeAllVaults: true, recoveryEnabled: false, exportAllowed },
	orgKey: null,
	membership: {
		memberId: 'm1',
		key: { keyId: 1, publicKey: b64(3), privateWrap: 'mw' },
	},
	teams: [],
	pendingKeyRequests: 0,
});
const vaultOf = (id: string, extra: object = {}) => ({
	id,
	name: 'n',
	keyVersion: 1,
	revision: 1,
	role: 'manage',
	grant: { envelope: 'g', keyVersion: 1 },
	travelSafe: false,
	approvalRequired: false,
	orgId: null,
	via: 'user',
	keyStale: false,
	rotating: null,
	...extra,
});
const folderOf = (id: string, parentId: string | null) => ({
	id,
	parentId,
	name: 'enc',
	revision: 1,
	deletedAt: null,
});

/// v1 private (item a in folder f1 below f0), v2 org vault of o1 (item c),
/// v3 data vault (item d); f2 is used by nobody.
async function loadVaults(role: string, exportAllowed: boolean) {
	crypto.unwrapMembershipKey.mockResolvedValue(20);
	crypto.publicKeyOf.mockResolvedValue(new Uint8Array(32).fill(3));
	crypto.openVaultName.mockImplementation(async (_k, id: string) =>
		id === 'v2' ? 'Acme vault' : 'Private'
	);
	api.sync.mockResolvedValue({
		vaults: [
			vaultOf('v1'),
			vaultOf('v2', { orgId: 'o1', via: 'member' }),
			vaultOf('v3', { data: true }),
		],
		items: [
			dto('a'),
			dto('c', { vaultId: 'v2' }),
			dto('d', { vaultId: 'v3' }),
		],
		folders: [
			folderOf('f0', null),
			folderOf('f1', 'f0'),
			folderOf('f2', null),
		],
		metas: [{ itemId: 'a', data: 'm', revision: 1 }],
		orgMetas: [],
		orgs: [org(role, exportAllowed)],
	});
	await items.load();
}
const box = (id: string) =>
	q<HTMLInputElement>(
		`[data-testid=export-vault-${id}] input, input[data-testid=export-vault-${id}]`
	)!;
const titlesOf = (payload: ExportPayloadJs) =>
	payload.items.map((i) => i.item.title).sort();

test('export contains only the chosen vaults and their folders', async () => {
	await loadVaults('member', true);
	mountIt(ExportPanel);
	// All readable vaults are chosen; the data vault is not offered.
	expect(box('v1').checked).toBe(true);
	expect(box('v2').checked).toBe(true);
	expect(q('[data-testid=export-vault-v3]')).toBeNull();
	box('v2').click();
	await flushPromises();
	await click('[data-testid=export-csv]');
	await click('[role=dialog] input[type=checkbox]');
	await click('[data-testid=csv-confirm]');
	const payload = importApi.exportCsv.mock.calls[0][0];
	expect(titlesOf(payload)).toEqual(['Alpha']);
	// f1 and its parent f0; f2 is used by no exported item.
	const [f0, f1] = payload.folders;
	expect(payload.folders).toHaveLength(2);
	expect([f0.parentId, f1.parentId]).toEqual([null, f0.id]);
	expect(payload.items[0].folderId).toBe(f1.id);
});

test('the export panel names chosen vaults whose folders cannot be read', async () => {
	await loadVaults('member', true);
	mountIt(ExportPanel);
	expect(q('[data-testid=export-folders-unreadable]')).toBeNull();
	items.vaults.find((v) => v.id === 'v2')!.foldersUnreadable = true;
	await flushPromises();
	expect(text('[data-testid=export-folders-unreadable]')).toContain(
		'Acme vault'
	);
	box('v2').click();
	await flushPromises();
	expect(q('[data-testid=export-folders-unreadable]')).toBeNull();
});

test('member cannot choose org vaults when export is blocked', async () => {
	await loadVaults('member', false);
	mountIt(ExportPanel);
	expect(box('v2').disabled).toBe(true);
	expect(box('v2').checked).toBe(false);
	expect(box('v1').disabled).toBe(false);
	expect(text('[data-testid=export-panel]')).toContain(
		en.transfer.exportBlocked
	);
	await startEncryptedExportOnMounted();
	const payload = importApi.sealExport.mock.calls[0][1];
	expect(titlesOf(payload)).toEqual(['Alpha']);
});

test('admin can export them', async () => {
	await loadVaults('admin', false);
	mountIt(ExportPanel);
	expect(box('v2').disabled).toBe(false);
	expect(box('v2').checked).toBe(true);
	await startEncryptedExportOnMounted();
	expect(titlesOf(importApi.sealExport.mock.calls[0][1])).toEqual([
		'Alpha',
		'data-c',
	]);
});

test('an org vault of an org not known here counts as blocked', async () => {
	await loadVaults('owner', true);
	// As if v2 belonged to an org this client has not loaded.
	items.vaults.find((v) => v.id === 'v2')!.orgId = 'o2';
	mountIt(ExportPanel);
	expect(box('v2').disabled).toBe(true);
	expect(box('v2').checked).toBe(false);
	await startEncryptedExportOnMounted();
	expect(titlesOf(importApi.sealExport.mock.calls[0][1])).toEqual(['Alpha']);
});

test('data vaults are never exported', async () => {
	await loadVaults('owner', true);
	mountIt(ExportPanel);
	await startEncryptedExportOnMounted();
	const titles = titlesOf(importApi.sealExport.mock.calls[0][1]);
	expect(titles).not.toContain('data-d');
	expect(titles).toEqual(['Alpha', 'data-c']);
});

async function confirmCsv() {
	await click('[data-testid=export-csv]');
	await click('[role=dialog] input[type=checkbox]');
	await click('[data-testid=csv-confirm]');
}

test('a blocked org vault never gets into a csv file either', async () => {
	await loadVaults('member', false);
	mountIt(ExportPanel);
	await confirmCsv();
	expect(titlesOf(importApi.exportCsv.mock.calls[0][0])).toEqual(['Alpha']);
});

test('the policy changes while the csv dialog is open: the vault is left out', async () => {
	await loadVaults('member', true);
	mountIt(ExportPanel);
	expect(box('v2').checked).toBe(true);
	await click('[data-testid=export-csv]');
	await click('[role=dialog] input[type=checkbox]');
	// A sync meanwhile brings the block.
	await loadVaults('member', false);
	await flushPromises();
	await click('[data-testid=csv-confirm]');
	expect(titlesOf(importApi.exportCsv.mock.calls[0][0])).toEqual(['Alpha']);
	expect(box('v2').disabled).toBe(true);
});

test('the export itself refuses a blocked vault and an empty choice', async () => {
	await loadVaults('member', false);
	const signal = new AbortController().signal;
	await expect(exportCsvFile(signal, ['v1', 'v2'])).rejects.toThrow(
		'EXPORT_BLOCKED'
	);
	await expect(exportEncrypted(STRONG, signal, ['v2'])).rejects.toThrow(
		'EXPORT_BLOCKED'
	);
	await expect(exportCsvFile(signal, [])).rejects.toThrow('EXPORT_EMPTY');
	// A vault not here any more counts as not chosen.
	await expect(exportCsvFile(signal, ['gone'])).rejects.toThrow(
		'EXPORT_EMPTY'
	);
	expect(importApi.exportCsv).not.toHaveBeenCalled();
	expect(importApi.sealExport).not.toHaveBeenCalled();
	expect(downloads).toEqual([]);

	// In the panel: nothing chosen and Enter in the password field.
	mountIt(ExportPanel);
	box('v1').click();
	await flushPromises();
	await type('[data-testid=export-password]', STRONG);
	await type('[data-testid=export-password2]', STRONG);
	q('[data-testid=export-panel] form')!.dispatchEvent(
		new Event('submit', { bubbles: true, cancelable: true })
	);
	await vi.waitFor(() =>
		expect(text('[data-testid=export-error]')).toBe(
			en.transfer.errors.EXPORT_EMPTY
		)
	);
	expect(importApi.sealExport).not.toHaveBeenCalled();
});

test('a folder whose parent is gone is exported at the top', async () => {
	await loadVaults('owner', true);
	// f0 is gone here (deleted elsewhere, not synced yet as a subtree).
	items.folders = items.folders.filter((f) => f.id !== 'f0');
	mountIt(ExportPanel);
	await confirmCsv();
	const payload = importApi.exportCsv.mock.calls[0][0];
	expect(payload.folders).toEqual([
		{ id: expect.any(String) as string, parentId: null, name: 'Work' },
	]);
});

async function startEncryptedExportOnMounted() {
	await type('[data-testid=export-password]', STRONG);
	await type('[data-testid=export-password2]', STRONG);
	await click('[data-testid=export-encrypted]');
	await vi.waitFor(() => expect(importApi.sealExport).toHaveBeenCalled());
}

// --- import -------------------------------------------------------------

const imported = (title: string, extra: object = {}) => ({
	item: login(title),
	folder: null,
	tags: [],
	favorite: false,
	trashed: false,
	history: [],
	createdAt: null,
	...extra,
});
const bytes = new TextEncoder().encode('file');
async function choose(w: VueWrapper) {
	const file = new File([bytes], 'in.json');
	w.findComponent(FileUpload).vm.$emit('filesChange', [file]);
	await flushPromises();
}

test('import wizard: detect → password → preview → batches of ≤100 items and ≤6 MiB', async () => {
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({ kind: 'wireVault' });
	importApi.importFile.mockResolvedValue({
		folders: ['A', 'A/B'],
		items: [
			...Array.from({ length: 249 }, (_, i) =>
				imported('n' + i, { folder: 'A/B', tags: ['x'] })
			),
			imported('with history', {
				history: [login('h1'), login('h2')],
				trashed: true,
			}),
		],
		warnings: [{ rowOrIndex: 3, code: 'LINKED_FIELD', detail: 'F' }],
	});
	await choose(w);
	expect(importApi.detectImport).toHaveBeenCalledTimes(1);
	// Parsing happened in a disposable worker that is gone again.
	expect(terminate).toHaveBeenCalled();
	expect(q('[data-testid=import-password]')).not.toBeNull();
	await type('[data-testid=import-password]', 'pw');
	await click('[data-testid=import-password-submit]');
	expect(importApi.importFile.mock.calls[0][1]).toEqual({ password: 'pw' });

	const preview = text('[data-testid=import-preview]');
	expect(preview).toContain('250');
	expect(preview).toContain(en.transfer.warning.LINKED_FIELD);
	// The vault already holds items: the preview says so.
	expect(preview).toContain(en.transfer.nonEmpty);
	await click('[data-testid=import-start]');

	// All folders in one change of the vault's tree, before the items.
	expect(api.putFolders.mock.calls).toEqual([
		['v1', 0, { data: 'tree', keyVersion: 1 }],
	]);
	expect(api.putFolders.mock.invocationCallOrder[0]).toBeLessThan(
		api.importItems.mock.invocationCallOrder[0]
	);
	const [a, b] = crypto.sealVaultFolders.mock.calls[0][3].folders;
	expect([a, b]).toEqual([
		{ id: expect.any(String) as string, parentId: null, name: 'A' },
		{ id: expect.any(String) as string, parentId: a.id, name: 'B' },
	]);
	expect(crypto.sealItemOrgMeta.mock.calls[0][3]).toEqual({
		collections: [],
		folderId: b.id,
	});
	const batches = api.importItems.mock.calls.map(
		(c) =>
			c[1] as {
				id: string;
				history?: unknown[];
				trashed?: boolean;
				meta?: string;
			}[]
	);
	expect(batches.map((b) => b.length)).toEqual([100, 100, 50]);
	const all = batches.flat();
	expect(new Set(all.map((i) => i.id)).size).toBe(250);
	expect(all[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
	expect(all[0]).toMatchObject({
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		schemaVersion: 1,
		meta: 'meta',
		orgMeta: { data: 'place', itemKeyVersion: 1 },
	});
	const last = all.at(-1)!;
	expect(last.trashed).toBe(true);
	expect(last.history).toHaveLength(2);
	// History is sealed with the same new id and key as the item.
	const calls = crypto.sealItem.mock.calls.filter((c) => c[1] === last.id);
	expect(calls).toHaveLength(3);
	expect(new Set(calls.map((c) => c[0])).size).toBe(1);
	expect(q('[data-testid=import-done]')).not.toBeNull();
	expect(text('[data-testid=import-done]')).toContain('250');
});

test('import batches stay under 6 MiB; a huge item loses its oldest history and says so', async () => {
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({ kind: 'bitwardenCsv' });
	importApi.importFile.mockResolvedValue({
		folders: [],
		items: [
			...Array.from({ length: 5 }, (_, i) => imported('s' + i)),
			imported('huge', {
				history: [login('1'), login('2'), login('3'), login('4')],
			}),
		],
		warnings: [],
	});
	crypto.sealItem.mockImplementation(async () => 'x'.repeat((5 * MIB) / 2));
	await choose(w);
	await flushPromises();
	await click('[data-testid=import-start]');
	const batches = api.importItems.mock.calls.map(
		(c) => c[1] as { data: string; history?: { data: string }[] }[]
	);
	const size = (b: unknown) => JSON.stringify(b).length;
	// Five items of 2.5 MiB: two per batch.
	expect(batches.slice(0, 3).map((b) => b.length)).toEqual([2, 2, 1]);
	const hugeBatch = batches.at(-1)!;
	expect(hugeBatch).toHaveLength(1);
	expect(size(hugeBatch)).toBeLessThanOrEqual(8 * MIB);
	expect(hugeBatch[0].history!.length).toBe(2);
	expect(text('[data-testid=import-done]')).toContain(
		en.transfer.warning.HISTORY_TRUNCATED
	);
	for (const b of batches.slice(0, 3))
		expect(size(b)).toBeLessThanOrEqual(6 * MIB);
});

test('generic csv shows mapping with preview rows and imports with it', async () => {
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({
		kind: 'genericCsv',
		headers: ['Site', 'User', 'Pass'],
		delimiter: ';',
	});
	importApi.previewCsv.mockResolvedValue([
		['s1', 'u1', 'p1'],
		['s2', 'u2', 'p2'],
	]);
	importApi.importFile.mockResolvedValue({
		folders: [],
		items: [imported('s1')],
		warnings: [],
	});
	await choose(w);
	expect(importApi.previewCsv).toHaveBeenCalledWith(
		expect.anything(),
		';',
		5
	);
	expect(text('[data-testid=csv-preview]')).toContain('s2');
	expect(text('[data-testid=csv-preview]')).toContain('Pass');
	const pick = async (field: string, value: string) => {
		const select = q<HTMLSelectElement>(`[data-testid=map-${field}]`)!;
		select.value = value;
		select.dispatchEvent(new Event('change', { bubbles: true }));
		await flushPromises();
	};
	await pick('title', '0');
	await pick('username', '1');
	await pick('password', '2');
	await click('[data-testid=mapping-submit]');
	expect(importApi.importFile.mock.calls[0][1]).toEqual({
		mapping: { title: 0, username: 1, password: 2 },
	});
	expect(q('[data-testid=import-preview]')).not.toBeNull();
});

test('wrong password shows DECRYPT_FAILED message; IMPORT_FORMAT shows the row', async () => {
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({ kind: 'wireVault' });
	importApi.importFile.mockRejectedValueOnce(new Error('DECRYPT_FAILED'));
	await choose(w);
	await type('[data-testid=import-password]', 'nope');
	await click('[data-testid=import-password-submit]');
	expect(text('[data-testid=import-error]')).toContain(
		en.transfer.errors.DECRYPT_FAILED
	);
	// Still on the password step: the user can try again.
	expect(q('[data-testid=import-password]')).not.toBeNull();

	importApi.detectImport.mockResolvedValue({ kind: 'bitwardenCsv' });
	importApi.importFile.mockRejectedValueOnce(
		Object.assign(new Error('IMPORT_FORMAT'), { row: 7 })
	);
	await choose(w);
	expect(text('[data-testid=import-error]')).toContain('line 7');
	expect(terminate).toHaveBeenCalled();
});

test('folders that cannot be saved stop the import with the error shown', async () => {
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({ kind: 'bitwardenCsv' });
	importApi.importFile.mockResolvedValue({
		folders: ['A'],
		items: [imported('one', { folder: 'A' })],
		warnings: [],
	});
	api.putFolders.mockRejectedValue(
		Object.assign(new Error('RL'), { code: 'RL', status: 429 })
	);
	await choose(w);
	await click('[data-testid=import-start]');
	expect(text('[data-testid=import-error]')).toBe(
		`${en.transfer.nothingSaved} ${en.errors.RL}`
	);
	expect(q('[data-testid=import-file]')).not.toBeNull();
	expect(api.putFolders).toHaveBeenCalledOnce();
	expect(api.importItems).not.toHaveBeenCalled();
	// Too many long names: said of the folders, not of an entry.
	crypto.sealVaultFolders.mockRejectedValueOnce(new Error('ITEM_TOO_LARGE'));
	await choose(w);
	await click('[data-testid=import-start]');
	expect(text('[data-testid=import-error]')).toBe(
		`${en.transfer.nothingSaved} ${en.transfer.errors.ITEM_TOO_LARGE}`
	);
});

test('of many folders that did not fit only some are listed, with the number of the others', async () => {
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({ kind: 'bitwardenCsv' });
	importApi.importFile.mockResolvedValue({
		folders: Array.from({ length: 25 }, (_, i) => `${i}${'x'.repeat(200)}`),
		items: [imported('one')],
		warnings: [{ rowOrIndex: 1, code: 'SKIPPED_EMPTY', detail: '' }],
	});
	await choose(w);
	await click('[data-testid=import-start]');
	const lines = [
		...document.body.querySelectorAll('[data-testid=import-done] li'),
	].map((li) => li.textContent.trim());
	expect(lines).toHaveLength(12);
	expect(lines[0]).toContain(en.transfer.warning.SKIPPED_EMPTY);
	expect(lines.at(-1)).toBe('and 15 more folders');
});

test('a failing batch stops the import and reports saved batches', async () => {
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({ kind: 'bitwardenCsv' });
	importApi.importFile.mockResolvedValue({
		folders: [],
		items: Array.from({ length: 250 }, (_, i) => imported('n' + i)),
		warnings: [],
	});
	api.importItems
		.mockResolvedValueOnce({ imported: 100 })
		.mockRejectedValueOnce(
			Object.assign(new Error('IT-EX'), { code: 'IT-EX', status: 409 })
		);
	await choose(w);
	await click('[data-testid=import-start]');
	expect(api.importItems).toHaveBeenCalledTimes(2);
	const message = text('[data-testid=import-error]');
	expect(message).toContain('1 of 3 batches');
	expect(message).toContain('100 items');
	expect(message).toContain(en.transfer.duplicates);
});

test('lock during import aborts and clears intermediate data', async () => {
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({ kind: 'bitwardenCsv' });
	importApi.importFile.mockResolvedValue({
		folders: [],
		items: Array.from({ length: 250 }, (_, i) => imported('n' + i)),
		warnings: [],
	});
	api.importItems.mockImplementation(async () => {
		useVaultStore().status = 'locked';
		items.clear();
		return { imported: 100 };
	});
	await choose(w);
	await click('[data-testid=import-start]');
	expect(api.importItems).toHaveBeenCalledTimes(1);
	expect(q('[data-testid=import-preview]')).toBeNull();
	expect(q('[data-testid=import-done]')).toBeNull();
	expect(q('[data-testid=import-error]')).toBeNull();
	expect(w.text()).not.toContain('n1');

	// Locking while the worker still parses terminates it.
	useVaultStore().status = 'unlocked';
	await flushPromises();
	terminate.mockClear();
	importApi.importFile.mockReturnValue(new Promise(() => {}));
	await choose(w);
	// Only the finished detection step was terminated so far.
	expect(terminate).toHaveBeenCalledTimes(1);
	useVaultStore().status = 'locked';
	await flushPromises();
	expect(terminate.mock.calls.length).toBeGreaterThan(1);
});

// --- ssh export ---------------------------------------------------------

const sshField = (keyType: string) => ({
	id: 'key',
	type: 'sshKey',
	role: null,
	label: null,
	value: {
		privateKey: 'PRIV',
		publicKey: 'ssh-x pub',
		fingerprint: 'SHA256:x',
		keyType,
		comment: 'me',
	},
});
const mountSsh = (keyType: string) =>
	mountIt(FieldView, {
		field: sshField(keyType),
		label: 'Key',
		title: 'My/Server: key',
	});

test('ssh export: pkcs1 hidden for non-rsa keys; passphrase asked twice; download named after the item', async () => {
	mountSsh('ssh-ed25519');
	await click('[data-testid=ssh-export]');
	const formats = () =>
		qa('[data-testid=ssh-export-format] option').map(
			(o) => (o as HTMLOptionElement).value
		);
	expect(formats()).toEqual(['openssh', 'pkcs8', 'ppk3']);
	mounted!.unmount();
	document.body.innerHTML = '';

	mountSsh('ssh-rsa');
	await click('[data-testid=ssh-export]');
	expect(formats()).toEqual(['openssh', 'pkcs8', 'pkcs1', 'ppk3']);

	const format = q<HTMLSelectElement>('[data-testid=ssh-export-format]')!;
	format.value = 'ppk3';
	format.dispatchEvent(new Event('change', { bubbles: true }));
	await type('[data-testid=ssh-export-passphrase]', 'secret');
	await type('[data-testid=ssh-export-passphrase2]', 'different');
	ui.confirm.mockResolvedValue(true);
	await click('[data-testid=ssh-export-private]');
	expect(text('[data-testid=ssh-export-error]')).toContain(
		en.transfer.mismatch
	);
	expect(crypto.exportSshKey).not.toHaveBeenCalled();

	await type('[data-testid=ssh-export-passphrase2]', 'secret');
	crypto.exportSshKey.mockResolvedValue('PPK-TEXT');
	ui.confirm.mockResolvedValueOnce(false);
	await click('[data-testid=ssh-export-private]');
	// Without the confirmation the private part is not exported.
	expect(crypto.exportSshKey).not.toHaveBeenCalled();
	await click('[data-testid=ssh-export-private]');
	expect(crypto.exportSshKey).toHaveBeenCalledWith(
		'PRIV',
		'ppk3',
		'secret',
		'me'
	);
	expect(downloads.at(-1)!.name).toBe('My_Server_ key.ppk');
	expect(await downloads.at(-1)!.blob.text()).toBe('PPK-TEXT');
	// Only the private export reports, once, before its file.
	expect(audit.at).toEqual([0]);

	// The public key needs no confirmation and keeps its .pub name.
	await click('[data-testid=ssh-export]');
	await click('[data-testid=ssh-export-public]');
	expect(downloads.at(-1)!.name).toBe('My_Server_ key.pub');
	expect(await downloads.at(-1)!.blob.text()).toBe('ssh-x pub');
});

test('transfer texts exist in en and de', () => {
	const keys = (o: Record<string, unknown>, p = ''): string[] =>
		Object.entries(o).flatMap(([k, v]) =>
			typeof v === 'object'
				? keys(v as Record<string, unknown>, p + k + '.')
				: [p + k]
		);
	expect(keys(de.transfer).sort()).toEqual(keys(en.transfer).sort());
});

test('csv preview keeps quoted delimiters and line breaks and skips the header', async () => {
	const { csvPreview } = await import('@wirevault/client/crypto/csvPreview');
	const file = new TextEncoder().encode(
		'﻿a;b\r\n"x;1";"two\nlines"\r\n\r\n"q""t";z\n'
	);
	expect(csvPreview(file, ';', 5)).toEqual([
		['x;1', 'two\nlines'],
		['q"t', 'z'],
	]);
	expect(csvPreview(file, ';', 1)).toEqual([['x;1', 'two\nlines']]);
});

test('lock while the private ssh key is being exported: nothing is downloaded', async () => {
	mountSsh('ssh-rsa');
	await click('[data-testid=ssh-export]');
	let finish!: (text: string) => void;
	crypto.exportSshKey.mockReturnValue(
		new Promise<string>((resolve) => (finish = resolve))
	);
	ui.confirm.mockResolvedValue(true);
	await click('[data-testid=ssh-export-private]');
	expect(crypto.exportSshKey).toHaveBeenCalledTimes(1);
	useVaultStore().status = 'locked';
	await flushPromises();
	finish('PRIVATE-TEXT');
	await flushPromises();
	expect(downloads).toHaveLength(0);

	// A confirmation answered after the lock does not export either.
	useVaultStore().status = 'unlocked';
	crypto.exportSshKey.mockClear();
	await click('[data-testid=ssh-export]');
	ui.confirm.mockImplementation(async () => {
		useVaultStore().status = 'locked';
		return true;
	});
	await click('[data-testid=ssh-export-private]');
	expect(crypto.exportSshKey).not.toHaveBeenCalled();
});

test('lock during the strength check: the encrypted export does not run', async () => {
	mountIt(ExportPanel);
	await type('[data-testid=export-password]', STRONG);
	await type('[data-testid=export-password2]', STRONG);
	q('[data-testid=export-encrypted]')!.click();
	useVaultStore().status = 'locked';
	await new Promise((resolve) => setTimeout(resolve, 1500));
	expect(importApi.sealExport).not.toHaveBeenCalled();
	expect(downloads).toHaveLength(0);
});

test('lock while the export file is sealed: the worker is terminated, nothing is downloaded', async () => {
	importApi.sealExport.mockReturnValue(new Promise<string>(() => {}));
	await startEncryptedExport(STRONG, STRONG);
	await vi.waitFor(() => expect(importApi.sealExport).toHaveBeenCalled());
	expect(terminate).not.toHaveBeenCalled();
	useVaultStore().status = 'locked';
	await flushPromises();
	expect(terminate).toHaveBeenCalled();
	expect(downloads).toHaveLength(0);
});

// The wizard on its route, as in the app: it guards leaving the route.
let wizardRouter: Router;
async function mountWizard() {
	wizardRouter = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', component: ImportWizard },
			{ path: '/other', component: { template: '<div />' } },
		],
	});
	await wizardRouter.push('/');
	const wrapper = mount(() => h(RouterView), {
		attachTo: document.body,
		global: { plugins: [wizardRouter, i18nPlugin()] },
	});
	mounted = wrapper;
	await flushPromises();
	return wrapper;
}

async function startRunningImport() {
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({ kind: 'bitwardenCsv' });
	importApi.importFile.mockResolvedValue({
		folders: [],
		items: [imported('one')],
		warnings: [],
	});
	api.importItems.mockReturnValue(new Promise(() => {}));
	await choose(w);
	await click('[data-testid=import-start]');
	expect(api.importItems).toHaveBeenCalledTimes(1);
	return wizardRouter;
}

test('leaving while the import runs asks first and stays on no', async () => {
	const router = await startRunningImport();
	ui.confirm.mockResolvedValueOnce(false);
	await router.push('/other');
	expect(ui.confirm).toHaveBeenCalledTimes(1);
	expect(router.currentRoute.value.path).toBe('/');
	ui.confirm.mockResolvedValueOnce(true);
	await router.push('/other');
	expect(router.currentRoute.value.path).toBe('/other');
});

test('lock while the import runs aborts without asking', async () => {
	const router = await startRunningImport();
	useVaultStore().status = 'locked';
	items.clear();
	await flushPromises();
	await router.push('/other');
	expect(ui.confirm).not.toHaveBeenCalled();
	expect(router.currentRoute.value.path).toBe('/other');
});

test('the import goes to the chosen vault; only vaults with write are offered', async () => {
	const vaultDto = (id: string, role: string) => ({
		id,
		name: 'n',
		keyVersion: 1,
		revision: 1,
		role,
		grant: { envelope: 'g', keyVersion: 1 },
		travelSafe: false,
		approvalRequired: false,
		orgId: null,
		via: 'user',
		keyStale: false,
	});
	api.sync.mockResolvedValue({
		vaults: [
			vaultDto('v3', 'read'),
			vaultDto('v1', 'manage'),
			vaultDto('v2', 'write'),
		],
		items: [],
		folders: [],
		metas: [],
		orgMetas: [],
		orgs: [],
	});
	await items.load();
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({ kind: 'bitwardenCsv' });
	importApi.importFile.mockResolvedValue({
		folders: [],
		items: [imported('one')],
		warnings: [],
	});
	await choose(w);
	const target = q<HTMLSelectElement>('[data-testid=import-target]')!;
	expect([...target.options].map((o) => o.value).filter(Boolean)).toEqual([
		'v1',
		'v2',
	]);
	// The default is a private vault, whatever order the server sent.
	expect(target.value).toBe('v1');
	target.value = 'v2';
	target.dispatchEvent(new Event('change', { bubbles: true }));
	await flushPromises();
	await click('[data-testid=import-start]');
	expect(api.importItems.mock.calls[0][0]).toBe('v2');
	expect(crypto.sealItemKey.mock.calls[0][2]).toBe('v2');
});

test('a 1pux goes straight to the import with the instance attachment limit', async () => {
	const file = (name: string, content: Uint8Array) =>
		new File([content as Uint8Array<ArrayBuffer>], name);
	// Local ZIP header, then padding: a ZIP that is not a stored WireVault container.
	const zip = new Uint8Array(64);
	zip.set([0x50, 0x4b, 3, 4]);
	const w = await mountWizard();
	importApi.detectImport.mockResolvedValue({ kind: 'onePux' });
	importApi.importFile.mockResolvedValue({
		folders: [],
		items: [imported('one')],
		warnings: [],
	});
	w.findComponent(FileUpload).vm.$emit('filesChange', [file('a.1pux', zip)]);
	await flushPromises();
	expect(importApi.detectImport).toHaveBeenCalledTimes(1);
	expect(importApi.importFile.mock.calls[0][1]).toHaveProperty(
		'maxAttachmentBytes'
	);
	expect(q('[data-testid=import-preview]')).not.toBeNull();
});

test('a kdbx asks for password and key file and passes both to the import', async () => {
	const file = (name: string, content: Uint8Array) =>
		new File([content as Uint8Array<ArrayBuffer>], name);
	const w = await mountWizard();
	importApi.importFile.mockResolvedValue({
		folders: [],
		items: [imported('one')],
		warnings: [],
	});
	importApi.detectImport.mockResolvedValue({ kind: 'kdbx' });
	w.findComponent(FileUpload).vm.$emit('filesChange', [
		file('a.kdbx', bytes),
	]);
	await flushPromises();
	expect(q('[data-testid=import-keyfile]')).not.toBeNull();
	const input = q<HTMLInputElement>('[data-testid=import-keyfile]')!;
	Object.defineProperty(input, 'files', {
		value: [file('k.key', Uint8Array.of(9, 9))],
	});
	input.dispatchEvent(new Event('change'));
	await type('[data-testid=import-password]', 'pw');
	await click('[data-testid=import-password-submit]');
	const options = importApi.importFile.mock.calls[0][1] as {
		password: string;
		keyFile: Uint8Array;
	};
	expect(options.password).toBe('pw');
	expect([...options.keyFile]).toEqual([9, 9]);
});
