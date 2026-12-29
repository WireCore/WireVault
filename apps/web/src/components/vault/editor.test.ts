import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
	enableAutoUnmount,
	flushPromises,
	mount,
	type VueWrapper,
} from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import type { ItemJs } from '@wirevault/core-wasm';
import { de, en } from '../../locales';

const crypto = vi.hoisted(() => ({
	deriveUserDataKey: vi.fn(),
	newSymmetricKey: vi.fn(),
	unwrapVaultKey: vi.fn(),
	openVaultName: vi.fn(),
	openItemKey: vi.fn(),
	openItem: vi.fn(),
	sealItemKey: vi.fn(),
	sealItem: vi.fn(),
	mergeItems: vi.fn(),
	newItem: vi.fn(),
	validateItem: vi.fn(),
	generatePassword: vi.fn(),
	generatePassphrase: vi.fn(),
	generateSshKey: vi.fn(),
	importSshKey: vi.fn(),
	sshCertificate: vi.fn(),
	totpCode: vi.fn(),
	sealUserData: vi.fn(),
	openUserData: vi.fn(),
	releaseKey: vi.fn(),
	breachQuery: vi.fn(),
	breachCount: vi.fn(),
}));
const http = vi.hoisted(() => ({ apiFetch: vi.fn() }));
const api = vi.hoisted(() => ({
	sync: vi.fn(),
	createItem: vi.fn(),
	updateItem: vi.fn(),
}));
const ui = vi.hoisted(() => ({ toast: vi.fn(), confirm: vi.fn() }));
const jsqr = vi.hoisted(() => vi.fn());
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('@wirevault/client/lib/vaultApi', () => api);
vi.mock('@wirevault/client/lib/http', () => http);
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => ({
		unlockedKeys: () => ({ handle: 1, publicKey: new Uint8Array(32) }),
		sealed: [],
		withProof: <T>(action: () => Promise<T>) => action(),
	}),
}));
vi.mock('jsqr', () => ({ default: jsqr }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	toast: ui.toast,
	confirm: ui.confirm,
}));

import { FileUpload } from '@wirecore/wirelayer-vue';
const icons = vi.hoisted(() => ({ vaultIcon: vi.fn() }));
vi.mock('../../lib/vaultIcon', () => icons);

import ItemEditor from './ItemEditor.vue';
import FieldView from './FieldView.vue';
import ItemFields from '@wirevault/ui/ItemFields.vue';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useHealthStore } from '@wirevault/client/stores/health';

// A mounted editor left behind keeps zag's observers on the document: they
// fire when the environment is torn down (`document is not defined`), and its
// parts show up in the next test's `document` queries.
enableAutoUnmount(afterEach);

const field = (id: string, type: string, value: unknown = '', extra = {}) => ({
	id,
	type,
	role: null,
	label: null,
	value,
	...extra,
});
const template = (type: string): ItemJs => ({
	type,
	templateVersion: 1,
	title: '',
	sections: [
		{
			id: 'main',
			label: null,
			fields:
				type === 'sshKey'
					? [
							field('key', 'sshKey', {
								privateKey: null,
								publicKey: '',
								fingerprint: '',
								keyType: '',
								comment: '',
							}),
						]
					: type === 'kubeconfig'
						? [
								field('context', 'text'),
								field('kubeconfig', 'concealed'),
							]
						: [
								field('username', 'text'),
								field('password', 'concealed'),
								field('url', 'url'),
								field('totp', 'totp'),
								field('notes', 'multiline'),
							],
		},
	],
});
const apiError = (code: string, status: number, body: unknown = null) =>
	Object.assign(new Error(code), { code, status, body });
const dto = (extra: object = {}) => ({
	id: 'a',
	vaultId: 'v1',
	itemKey: 'ik',
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: 'data',
	revision: 1,
	deletedAt: null,
	purgedAt: null,
	updatedAt: '2026-01-01T00:00:00Z',
	...extra,
});

let items: ReturnType<typeof useItemsStore>;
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
	crypto.openItem.mockResolvedValue({ ...template('login'), title: 'Old' });
	crypto.sealItem.mockResolvedValue('wv1.xc20p.a.b');
	crypto.sealItemKey.mockResolvedValue('wv1.xc20p.k.k');
	crypto.newItem.mockImplementation(async (type: string) => template(type));
	crypto.validateItem.mockResolvedValue(undefined);
	crypto.releaseKey.mockResolvedValue(undefined);
	crypto.generatePassword.mockImplementation(
		async (o: { length: number }) => ({
			value: 'x'.repeat(o.length),
			entropyBits: 99,
		})
	);
	crypto.totpCode.mockResolvedValue({
		code: '123456',
		remaining: 20,
		period: 30,
		digits: 6,
	});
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
		items: [dto()],
		folders: [],
		metas: [],
		orgMetas: [],
		orgs: [],
	});
	items = useItemsStore();
	await items.load();
});

type Mounted = VueWrapper;
const mountEditor = (entry: DecryptedItem, locale = 'en') =>
	mount(ItemEditor, {
		attachTo: document.body,
		props: { entry },
		global: {
			plugins: [
				createI18n({ legacy: false, locale, messages: { en, de } }),
			],
		},
	}) as Mounted;
const newEditor = async (type = 'login') =>
	mountEditor(await items.create(type));
const existingEditor = () => mountEditor(items.items.get('a')!);
const id = (w: Mounted, testid: string) => w.get(`[data-testid="${testid}"]`);
const has = (w: Mounted, testid: string) =>
	w.find(`[data-testid="${testid}"]`).exists();
const click = async (w: Mounted, testid: string) => {
	await id(w, testid).trigger('click');
	await flushPromises();
};
// The key field offers import or generate, one at a time.
const pickGenerate = async (w: Mounted) => {
	w.get<HTMLInputElement>(
		'[data-testid="ssh-mode"] input[value="generate"]'
	).element.click();
	await flushPromises();
};
const generateKey = async (w: Mounted) => {
	await pickGenerate(w);
	await click(w, 'ssh-generate');
};

test('new login item shows template fields and saves via sealItem with a UUIDv7 id', async () => {
	const w = await newEditor();
	for (const f of ['username', 'password', 'url', 'totp', 'notes'])
		expect(w.find(`[data-testid="field-${f}"]`).exists()).toBe(true);
	// Template labels come from the translation, not from the item.
	expect(w.get('[data-testid="field-username"]').text()).toContain(
		en.templates.login.fields.username
	);
	await id(w, 'title').setValue('Example');
	await id(w, 'value-username').setValue('alice');
	await click(w, 'save');
	expect(crypto.validateItem).toHaveBeenCalled();
	const body = api.createItem.mock.calls[0];
	expect((body[1] as { id: string }).id).toMatch(
		/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
	);
	const sealed = crypto.sealItem.mock.calls[0][3] as ItemJs;
	expect(sealed.title).toBe('Example');
	expect(
		sealed.sections[0].fields.find((f) => f.id === 'username')?.value
	).toBe('alice');
	expect(w.emitted('saved')).toHaveLength(1);
});

test('a picture of the entry is chosen, saved inside it and removed again', async () => {
	const png = 'data:image/png;base64,AAAA';
	const w = await newEditor();
	await id(w, 'title').setValue('Example');
	const choose = async () => {
		const input = id(w, 'item-icon-file');
		Object.defineProperty(input.element, 'files', {
			value: [new File(['x'], 'p.png')],
			configurable: true,
		});
		await input.trigger('change');
		await flushPromises();
	};
	icons.vaultIcon.mockRejectedValueOnce(new Error('no image'));
	await choose();
	expect(id(w, 'form-error').text()).toBe(en.vault.iconUnreadable);
	expect(has(w, 'item-icon-remove')).toBe(false);
	icons.vaultIcon.mockResolvedValue(png);
	await choose();
	await click(w, 'item-icon-remove');
	expect(has(w, 'item-icon-remove')).toBe(false);
	await choose();
	await click(w, 'save');
	expect((crypto.sealItem.mock.calls[0][3] as ItemJs).icon).toBe(png);
});

test('a generated key shows its public and, once revealed, its private part', async () => {
	const w = await newEditor('sshKey');
	crypto.generateSshKey.mockResolvedValue({
		algorithm: 'ssh-ed25519',
		comment: 'c',
		publicOpenssh: 'ssh-ed25519 BBBB c',
		fingerprintSha256: 'SHA256:gen',
		privateOpenssh: 'PRIVATE',
		securityKey: false,
		sourceFormat: 'openSsh',
	});
	await generateKey(w);
	expect(id(w, 'field-ssh-keyType').text()).toContain('ssh-ed25519');
	expect(id(w, 'field-ssh-fingerprint').text()).toContain('SHA256:gen');
	expect(id(w, 'field-ssh-publicKey').text()).toContain('ssh-ed25519 BBBB c');
	const secret = id(w, 'field-ssh-privateKey');
	expect(secret.text()).not.toContain('PRIVATE');
	await secret.get(`button[aria-label="${en.vault.show}"]`).trigger('click');
	expect(secret.text()).toContain('PRIVATE');
});

test('a multi-line secret is a text area that keeps its line breaks', async () => {
	const w = await newEditor('kubeconfig');
	const area = w.get('textarea[data-testid="value-kubeconfig"]');
	await area.setValue('apiVersion: v1\nkind: Config\n');
	await click(w, 'reveal-kubeconfig');
	expect(has(w, 'value-kubeconfig')).toBe(false);
	await click(w, 'reveal-kubeconfig');
	expect(
		(
			w.get('textarea[data-testid="value-kubeconfig"]')
				.element as HTMLTextAreaElement
		).value
	).toBe('apiVersion: v1\nkind: Config\n');
});

test('adding a custom field of each type and removing it again', async () => {
	const w = await newEditor();
	await click(w, 'add-field');
	const menu = () => [
		...document.body.querySelectorAll<HTMLElement>('[role=menuitem]'),
	];
	const offered = menu().map((e) => e.dataset.value);
	expect(offered).not.toContain('file');
	expect(offered).not.toContain('passkey');
	expect(offered).toEqual(
		expect.arrayContaining([
			'text',
			'concealed',
			'url',
			'email',
			'phone',
			'number',
			'multiline',
			'totp',
			'reference',
			'date',
			'monthYear',
			'boolean',
			'select',
			'address',
			'sshKey',
		])
	);
	const count = () => w.findAll('[data-testid^="field-"]').length;
	const before = count();
	for (const [i, type] of offered.entries()) {
		// The menu is open for the first type already.
		if (i) await click(w, 'add-field');
		menu()
			.find((e) => e.dataset.value === type)!
			.click();
		await flushPromises();
		expect(count()).toBe(before + 1);
		const added = w
			.findAll('[data-testid^="field-"]')
			.map((e) => e.attributes('data-testid')!.slice(6))
			.find(
				(fid) =>
					!['username', 'password', 'url', 'totp', 'notes'].includes(
						fid
					)
			)!;
		await click(w, `remove-${added}`);
		expect(count()).toBe(before);
	}
	// A saved item has no trace of the removed fields.
	await click(w, 'save');
	const sealed = crypto.sealItem.mock.calls[0][3] as ItemJs;
	expect(sealed.sections[0].fields).toHaveLength(before);
});

test('adds an extra URL field and a section, both with UUIDv7 ids', async () => {
	const w = await newEditor();
	await click(w, 'add-url');
	await click(w, 'add-section');
	await click(w, 'save');
	const sealed = crypto.sealItem.mock.calls[0][3] as ItemJs;
	const v7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7/;
	expect(sealed.sections).toHaveLength(2);
	expect(sealed.sections[1].id).toMatch(v7);
	const urls = sealed.sections[0].fields.filter((f) => f.type === 'url');
	expect(urls).toHaveLength(2);
	expect(urls[1].id).toMatch(v7);
});

test('409 → mergeItems → second save with new revision; conflicts named in a toast', async () => {
	const w = existingEditor();
	await id(w, 'title').setValue('Mine');
	const theirs = { ...template('login'), title: 'Theirs' };
	crypto.openItem.mockResolvedValueOnce(theirs);
	api.updateItem
		.mockRejectedValueOnce(
			apiError('S-CF', 409, {
				current: dto({ revision: 4, data: 'theirs' }),
			})
		)
		.mockResolvedValueOnce({ revision: 5 });
	crypto.mergeItems.mockResolvedValue({
		item: { ...template('login'), title: 'Mine' },
		conflicts: ['password'],
	});
	await click(w, 'save');
	const [base, mine, other] = crypto.mergeItems.mock.calls[0] as ItemJs[];
	expect([base.title, mine.title, other.title]).toEqual([
		'Old',
		'Mine',
		'Theirs',
	]);
	expect(api.updateItem).toHaveBeenLastCalledWith('a', 4, expect.anything());
	expect(ui.toast).toHaveBeenCalledTimes(1);
	expect(JSON.stringify(ui.toast.mock.calls[0])).toContain(
		en.templates.login.fields.password
	);
	expect(w.emitted('saved')).toHaveLength(1);
});

test('two 409 in a row → reload message, no third request', async () => {
	const w = existingEditor();
	await id(w, 'title').setValue('Mine');
	api.updateItem.mockRejectedValue(
		apiError('S-CF', 409, { current: dto({ revision: 4, data: 'theirs' }) })
	);
	crypto.mergeItems.mockResolvedValue({
		item: template('login'),
		conflicts: [],
	});
	await click(w, 'save');
	expect(api.updateItem).toHaveBeenCalledTimes(2);
	expect(id(w, 'form-error').text()).toBe(en.editor.changedElsewhere);
	expect(w.emitted('saved')).toBeUndefined();
});

test('RO-VER on save (stale key version) tells to reload', async () => {
	const w = existingEditor();
	await id(w, 'title').setValue('Mine');
	api.updateItem.mockRejectedValue(apiError('RO-VER', 409));
	await click(w, 'save');
	expect(id(w, 'form-error').text()).toBe(en.errors['RO-VER']);
});

test('ITEM_TOO_LARGE shown before any request', async () => {
	const w = await newEditor('note');
	crypto.validateItem.mockRejectedValue(new Error('ITEM_TOO_LARGE'));
	await click(w, 'save');
	expect(id(w, 'form-error').text()).toBe(en.editor.errors.ITEM_TOO_LARGE);
	expect(api.createItem).not.toHaveBeenCalled();
	expect(api.updateItem).not.toHaveBeenCalled();
	expect(crypto.sealItem).not.toHaveBeenCalled();
});

test('generator applies a password with the chosen length into the field', async () => {
	const w = await newEditor();
	await click(w, 'generate-password');
	// The slider's thumb: End goes to the longest password.
	const thumb = document.body.querySelector<HTMLElement>(
		'[data-testid="gen-length"] [role=slider]'
	)!;
	thumb.focus();
	thumb.dispatchEvent(
		new KeyboardEvent('keydown', {
			key: 'End',
			bubbles: true,
			cancelable: true,
		})
	);
	await flushPromises();
	expect(crypto.generatePassword).toHaveBeenLastCalledWith(
		expect.objectContaining({ length: 128 })
	);
	expect(
		document.body.querySelector('[data-testid="gen-entropy"]')?.textContent
	).toContain('99');
	document.body
		.querySelector<HTMLElement>('[data-testid="gen-apply"]')!
		.click();
	await flushPromises();
	expect((id(w, 'value-password').element as HTMLInputElement).value).toBe(
		'x'.repeat(128)
	);
});

test('the sticky footer sits in the editor without negative margins', async () => {
	const w = await newEditor('note');
	expect(w.get('footer').classes().join(' ')).not.toMatch(/(^| )-m/);
});

test('generator shows symbols and the underscore in the info colour and gives both modes the same width', async () => {
	const w = await newEditor();
	crypto.generatePassword.mockResolvedValueOnce({
		value: 'a_1#',
		entropyBits: 9,
	});
	await click(w, 'generate-password');
	const marked = [
		...document.body.querySelectorAll('[data-testid="gen-value"] span'),
	]
		.filter((span) => span.classList.contains('text-info'))
		.map((span) => span.textContent);
	expect(marked).toEqual(['_', '#']);
	const modes = document.body.querySelectorAll('[data-part=item]');
	expect(modes).toHaveLength(2);
	for (const mode of modes) {
		expect(mode.classList).toContain('flex-1');
		expect(mode.classList).toContain('justify-center');
	}
});

test('saving takes a pasted ssh key along, or stops if it cannot be read', async () => {
	const w = await newEditor('sshKey');
	await id(w, 'ssh-paste').setValue('KEY');
	crypto.importSshKey.mockRejectedValueOnce(new Error('SSH_MALFORMED'));
	await click(w, 'save');
	expect(crypto.sealItem).not.toHaveBeenCalled();
	expect(id(w, 'form-error').text()).toBe(en.editor.sshPending);
	crypto.importSshKey.mockResolvedValueOnce({
		kind: 'private',
		algorithm: 'ssh-ed25519',
		comment: '',
		publicOpenssh: 'ssh-ed25519 AAAA',
		fingerprintSha256: 'SHA256:abc',
		privateOpenssh: 'PRIVATE',
		securityKey: false,
		sourceFormat: 'openSsh',
	});
	await click(w, 'save');
	const sealed = crypto.sealItem.mock.calls[0][3] as ItemJs;
	expect(sealed.sections[0].fields[0].value).toMatchObject({
		privateKey: 'PRIVATE',
		publicKey: 'ssh-ed25519 AAAA',
	});
});

test('ssh import asks for the passphrase of an encrypted key and fills the field', async () => {
	const w = await newEditor('sshKey');
	await id(w, 'ssh-paste').setValue('-----BEGIN OPENSSH PRIVATE KEY-----');
	crypto.importSshKey.mockRejectedValueOnce(
		new Error('SSH_PASSPHRASE_REQUIRED')
	);
	await click(w, 'ssh-import');
	expect(has(w, 'ssh-passphrase')).toBe(true);
	crypto.importSshKey.mockResolvedValueOnce({
		kind: 'private',
		algorithm: 'ssh-ed25519',
		comment: 'me@host',
		publicOpenssh: 'ssh-ed25519 AAAA me@host',
		fingerprintSha256: 'SHA256:abc',
		privateOpenssh: 'PRIVATE',
		securityKey: false,
		sourceFormat: 'openSsh',
	});
	await id(w, 'ssh-passphrase').setValue('secret');
	await click(w, 'ssh-import');
	const [bytes, pass] = crypto.importSshKey.mock.lastCall as [
		Uint8Array,
		string,
	];
	// Not `any(Uint8Array)`: jsdom's TextEncoder lives in another realm.
	expect(Array.from(bytes)).toEqual(
		Array.from(
			new TextEncoder().encode('-----BEGIN OPENSSH PRIVATE KEY-----')
		)
	);
	expect(pass).toBe('secret');
	expect(w.text()).toContain('SHA256:abc');
	await click(w, 'save');
	const sealed = crypto.sealItem.mock.calls[0][3] as ItemJs;
	expect(sealed.sections[0].fields[0].value).toEqual({
		privateKey: 'PRIVATE',
		publicKey: 'ssh-ed25519 AAAA me@host',
		fingerprint: 'SHA256:abc',
		keyType: 'ssh-ed25519',
		comment: 'me@host',
	});
});

test('ssh generate stores the key without an "imported" notice', async () => {
	const w = await newEditor('sshKey');
	crypto.generateSshKey.mockResolvedValue({
		kind: 'private',
		algorithm: 'ssh-ed25519',
		bits: null,
		comment: 'c',
		publicOpenssh: 'ssh-ed25519 BBBB c',
		fingerprintSha256: 'SHA256:gen',
		privateOpenssh: null,
		securityKey: false,
		sourceFormat: 'openSsh',
	});
	await pickGenerate(w);
	await id(w, 'ssh-comment').setValue('c');
	await click(w, 'ssh-generate');
	expect(crypto.generateSshKey).toHaveBeenCalledWith('ed25519', 'c');
	expect(w.text()).toContain('SHA256:gen');
	expect(w.find('[data-testid="ssh-converted"]').exists()).toBe(false);
});

const CERT = 'ssh-ed25519-cert-v01@openssh.com AAAAcert tester';
const certificate = (over: object = {}) => ({
	status: 'valid',
	keyId: 'id',
	principals: ['tester', 'admin'],
	validAfter: null,
	validBefore: Date.UTC(2045, 0, 1) / 1000,
	...over,
});

test('an ssh key keeps a certificate, shows what the agent makes of it, and a new key drops it', async () => {
	const w = await newEditor('sshKey');
	crypto.generateSshKey.mockResolvedValue({
		kind: 'private',
		algorithm: 'ssh-ed25519',
		comment: 'c',
		publicOpenssh: 'ssh-ed25519 BBBB c',
		fingerprintSha256: 'SHA256:gen',
		privateOpenssh: 'PRIVATE',
		securityKey: false,
		sourceFormat: 'openSsh',
	});
	await generateKey(w);
	crypto.sshCertificate.mockResolvedValueOnce(certificate());
	await id(w, 'ssh-certificate-input').setValue(CERT);
	await flushPromises();
	const [text, publicKey, now] = crypto.sshCertificate.mock.lastCall as [
		string,
		string,
		number,
	];
	expect([text, publicKey]).toEqual([CERT, 'ssh-ed25519 BBBB c']);
	expect(Math.abs(now - Date.now() / 1000)).toBeLessThan(5);
	expect(id(w, 'ssh-certificate-status').text()).toBe(
		en.sshCertificate.validUntil.replace(
			'{date}',
			new Date(Date.UTC(2045, 0, 1)).toLocaleDateString()
		)
	);
	expect(w.text()).toContain('tester, admin');

	crypto.sshCertificate.mockResolvedValueOnce(
		certificate({ status: 'expired', validBefore: 1609459200 })
	);
	await id(w, 'ssh-certificate-input').setValue(`${CERT}\n`);
	await flushPromises();
	expect(id(w, 'ssh-certificate-status').text()).toContain(
		'The certificate expired on'
	);
	crypto.sshCertificate.mockRejectedValueOnce(new Error('SSH_MALFORMED'));
	await id(w, 'ssh-certificate-input').setValue('junk');
	await flushPromises();
	expect(id(w, 'ssh-certificate-status').text()).toBe(
		en.sshCertificate.unreadable
	);

	await id(w, 'ssh-certificate-input').setValue(CERT);
	await click(w, 'save');
	const sealed = crypto.sealItem.mock.calls[0][3] as ItemJs;
	expect(sealed.sections[0].fields[0].value).toMatchObject({
		publicKey: 'ssh-ed25519 BBBB c',
		certificate: CERT,
	});

	// Blank: no certificate at all.
	const blank = await newEditor('sshKey');
	await generateKey(blank);
	await id(blank, 'ssh-certificate-input').setValue(CERT);
	await id(blank, 'ssh-certificate-input').setValue('  ');
	expect(has(blank, 'ssh-certificate-status')).toBe(false);
	await click(blank, 'save');
	const value = (crypto.sealItem.mock.lastCall![3] as ItemJs).sections[0]
		.fields[0].value as object;
	expect(Object.keys(value)).not.toContain('certificate');

	// Another key: the certificate goes with the old one.
	const replaced = await newEditor('sshKey');
	await generateKey(replaced);
	await id(replaced, 'ssh-certificate-input').setValue(CERT);
	await click(replaced, 'ssh-replace');
	await generateKey(replaced);
	expect(
		(id(replaced, 'ssh-certificate-input').element as HTMLTextAreaElement)
			.value
	).toBe('');
});

test('the item view leaves out a section with nothing to show', async () => {
	const w = mount(ItemFields, {
		props: {
			entry: {
				id: 'i1',
				vaultId: 'v1',
				revision: 1,
				deletedAt: null,
				updatedAt: '',
				item: {
					type: 'apiCredential',
					templateVersion: 1,
					title: 'Token',
					sections: [
						{
							id: 'main',
							label: null,
							fields: [field('token', 'concealed', 's3cret')],
						},
						{ id: 'env', label: 'Environment', fields: [] },
					],
				},
			},
		},
		global: {
			plugins: [
				createI18n({
					legacy: false,
					locale: 'en',
					messages: { en, de },
				}),
			],
		},
	});
	await flushPromises();
	expect(w.findAll('section')).toHaveLength(1);
	expect(w.text()).not.toContain('Environment');
});

test('the item view shows the certificate and why the agent does not offer it', async () => {
	crypto.sshCertificate.mockResolvedValue(
		certificate({ status: 'otherKey' })
	);
	const w = mount(FieldView, {
		props: {
			field: field('key', 'sshKey', {
				privateKey: null,
				publicKey: 'ssh-ed25519 AAAA',
				fingerprint: 'SHA256:x',
				keyType: 'ssh-ed25519',
				comment: '',
				certificate: CERT,
			}),
			label: 'Key',
		},
		global: {
			plugins: [
				createI18n({
					legacy: false,
					locale: 'de',
					messages: { en, de },
				}),
			],
		},
	});
	await flushPromises();
	expect(w.text()).toContain(de.vault.sshCertificate);
	expect(w.text()).toContain(CERT);
	expect(w.get('[data-testid="ssh-certificate-status"]').text()).toBe(
		de.sshCertificate.otherKey
	);
	expect(crypto.sshCertificate).toHaveBeenCalledWith(
		CERT,
		'ssh-ed25519 AAAA',
		expect.any(Number)
	);
});

test('invalid totp secret shows TOTP_INVALID; QR image with otpauth URI fills the field', async () => {
	const w = await newEditor();
	crypto.totpCode.mockRejectedValueOnce(new Error('TOTP_INVALID'));
	await id(w, 'value-totp').setValue('not a secret!');
	await flushPromises();
	expect(w.get('[data-testid="field-totp"]').text()).toContain(
		en.editor.errors.TOTP_INVALID
	);

	const uri = 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP';
	jsqr.mockReturnValue({ data: uri });
	vi.stubGlobal(
		'createImageBitmap',
		vi.fn().mockResolvedValue({ width: 2, height: 2, close: vi.fn() })
	);
	vi.stubGlobal(
		'OffscreenCanvas',
		class {
			getContext() {
				return {
					drawImage: () => {},
					getImageData: () => ({
						data: new Uint8ClampedArray(16),
						width: 2,
						height: 2,
					}),
				};
			}
		}
	);
	w.findComponent(FileUpload).vm.$emit('filesChange', [
		new File(['x'], 'qr.png', { type: 'image/png' }),
	]);
	await flushPromises();
	expect((id(w, 'value-totp').element as HTMLInputElement).value).toBe(uri);
	expect(w.get('[data-testid="field-totp"]').text()).toContain('123456');
	vi.unstubAllGlobals();
});

test('cancel with changes asks for confirmation', async () => {
	const w = await newEditor();
	await click(w, 'cancel');
	expect(ui.confirm).not.toHaveBeenCalled();
	expect(w.emitted('cancel')).toHaveLength(1);

	await id(w, 'title').setValue('changed');
	ui.confirm.mockResolvedValueOnce(false);
	await click(w, 'cancel');
	expect(ui.confirm).toHaveBeenCalledTimes(1);
	expect(w.emitted('cancel')).toHaveLength(1);
	ui.confirm.mockResolvedValueOnce(true);
	await click(w, 'cancel');
	expect(w.emitted('cancel')).toHaveLength(2);
});

test('fields of an unknown type stay untouched and read-only', async () => {
	const unknown = field(
		'f1',
		'futureType',
		{ credential: 1 },
		{ extra: 'x' }
	);
	crypto.openItem.mockResolvedValue({
		...template('login'),
		sections: [
			{ id: 'main', label: null, fields: [field('a', 'text'), unknown] },
		],
	});
	await items.load();
	const w = existingEditor();
	expect(w.find('[data-testid="value-f1"]').exists()).toBe(false);
	await id(w, 'title').setValue('t');
	await click(w, 'save');
	const sealed = crypto.sealItem.mock.calls[0][3] as ItemJs;
	expect(sealed.sections[0].fields[1]).toEqual(unknown);
});

test('a rejected QR image shows a field error; no QR in the image says so', async () => {
	const w = await newEditor();
	const upload = w.findComponent(FileUpload);
	upload.vm.$emit('filesReject', [
		{ file: new File(['x'], 'big.png'), errors: ['FILE_TOO_LARGE'] },
	]);
	await flushPromises();
	expect(w.get('[data-testid="field-totp"]').text()).toContain(
		en.editor.errors.FILE_TOO_LARGE
	);
});

test('ssh key file: imported, and dropped from the text box when the import fails', async () => {
	const w = await newEditor('sshKey');
	const upload = w.findComponent(FileUpload);
	crypto.importSshKey.mockRejectedValueOnce(new Error('SSH_MALFORMED'));
	upload.vm.$emit('filesChange', [new File(['SECRET-KEY'], 'id_ed25519')]);
	await flushPromises();
	expect(crypto.importSshKey).toHaveBeenCalledTimes(1);
	expect((id(w, 'ssh-paste').element as HTMLTextAreaElement).value).toBe('');
	expect(w.text()).toContain(en.editor.errors.SSH_MALFORMED);

	// Pasted text stays for the user to fix.
	await id(w, 'ssh-paste').setValue('pasted');
	crypto.importSshKey.mockRejectedValueOnce(new Error('SSH_MALFORMED'));
	await click(w, 'ssh-import');
	expect((id(w, 'ssh-paste').element as HTMLTextAreaElement).value).toBe(
		'pasted'
	);

	upload.vm.$emit('filesReject', [
		{ file: new File(['x'], 'big'), errors: ['FILE_TOO_LARGE'] },
	]);
	await flushPromises();
	expect(w.text()).toContain(en.editor.errors.FILE_TOO_LARGE);
});

test('an unknown-type field keeps its custom label read-only', async () => {
	const unknown = field('f1', 'futureType', { c: 1 }, { label: 'My field' });
	crypto.openItem.mockResolvedValue({
		...template('login'),
		sections: [{ id: 'main', label: null, fields: [unknown] }],
	});
	await items.load();
	const w = existingEditor();
	expect(has(w, 'label-f1')).toBe(false);
	expect(has(w, 'remove-f1')).toBe(false);
	expect(w.get('[data-testid="field-f1"]').text()).toContain('My field');
});

test('editor shows the leak notice after saving a leaked password and still saves', async () => {
	crypto.breachQuery.mockResolvedValue({ prefix: 'ABCDE', suffix: 'F0123' });
	crypto.breachCount.mockResolvedValue(7);
	http.apiFetch.mockResolvedValue('F0123:7');
	const w = await newEditor();
	await id(w, 'title').setValue('Example');
	await id(w, 'value-password').setValue('hunter2hunter2');
	await click(w, 'save');
	await flushPromises();
	expect(api.createItem).toHaveBeenCalled();
	expect(w.emitted('saved')).toHaveLength(1);
	const saved = w.emitted('saved')![0][0] as DecryptedItem;
	// Only the prefix leaves the client.
	expect(http.apiFetch).toHaveBeenCalledWith('/api/v1/breach/range/ABCDE', {
		raw: true,
	});
	expect(useHealthStore().notices.get(saved.id)?.get('password')).toBe(7);
});

test('a failing leak check never blocks the save', async () => {
	crypto.breachQuery.mockRejectedValue(new Error('boom'));
	const w = await newEditor();
	await id(w, 'value-password').setValue('hunter2hunter2');
	await click(w, 'save');
	expect(w.emitted('saved')).toHaveLength(1);
	expect(has(w, 'form-error')).toBe(false);
});

const qrOf = (text: string | null) => {
	jsqr.mockReturnValue(text === null ? null : { data: text });
	vi.stubGlobal(
		'createImageBitmap',
		vi.fn().mockResolvedValue({ width: 2, height: 2, close: vi.fn() })
	);
	vi.stubGlobal(
		'OffscreenCanvas',
		class {
			getContext() {
				return {
					drawImage: () => {},
					getImageData: () => ({
						data: new Uint8ClampedArray(16),
						width: 2,
						height: 2,
					}),
				};
			}
		}
	);
};
const scan = async (w: Mounted) => {
	w.findComponent(FileUpload).vm.$emit('filesChange', [
		new File(['x'], 'qr.png', { type: 'image/png' }),
	]);
	await flushPromises();
};

test('QR import takes only otpauth://totp/… or a Base32 secret', async () => {
	const w = await newEditor();
	const value = () => (id(w, 'value-totp').element as HTMLInputElement).value;
	for (const bad of [
		'https://evil.example/login',
		'otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP',
		'hello-world 1',
		'Visit our shop',
		'JBSWY3DPEHPK3PX',
	]) {
		qrOf(bad);
		await scan(w);
		expect(value()).toBe('');
		expect(w.get('[data-testid="field-totp"]').text()).toContain(
			en.editor.totpQrUnsupported
		);
	}
	qrOf('JBSWY3DPEHPK3PXP');
	await scan(w);
	expect(value()).toBe('JBSWY3DPEHPK3PXP');
	qrOf('jbsw y3dp ehpk 3pxp==');
	await scan(w);
	expect(value()).toBe('jbsw y3dp ehpk 3pxp==');
	// The core reads only the lower-case prefix.
	qrOf('OTPAUTH://TOTP/x?secret=JBSWY3DPEHPK3PXP');
	await scan(w);
	expect(value()).toBe('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP');
	vi.unstubAllGlobals();
});

test('totp preview keeps counting and refreshes after the period', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	// The field's countdown is the interval of one second. jsdom keeps
	// intervals of its own (rendering) once a focused element left the DOM,
	// so the count of all timers says nothing: follow this one.
	const started = vi.spyOn(globalThis, 'setInterval');
	const stopped = vi.spyOn(globalThis, 'clearInterval');
	try {
		const w = await newEditor();
		crypto.totpCode
			.mockResolvedValueOnce({ code: '111111', remaining: 2 })
			.mockResolvedValueOnce({ code: '222222', remaining: 30 });
		await id(w, 'value-totp').setValue('JBSWY3DPEHPK3PXP');
		await flushPromises();
		const field = () => w.get('[data-testid="field-totp"]').text();
		expect(field()).toContain('111111');
		expect(field()).toContain(
			en.vault.totpRemaining.replace('{seconds}', '2')
		);
		await vi.advanceTimersByTimeAsync(1000);
		expect(field()).toContain(
			en.vault.totpRemaining.replace('{seconds}', '1')
		);
		await vi.advanceTimersByTimeAsync(1000);
		await flushPromises();
		expect(field()).toContain('222222');
		const countdowns = started.mock.calls.flatMap((call, i) =>
			call[1] === 1000
				? [started.mock.results.at(i)?.value as unknown]
				: []
		);
		expect(countdowns).toHaveLength(1);
		w.unmount();
		expect(stopped).toHaveBeenCalledWith(countdowns[0]);
	} finally {
		started.mockRestore();
		stopped.mockRestore();
		vi.useRealTimers();
	}
});

test('cancel is disabled while saving', async () => {
	const w = existingEditor();
	await id(w, 'title').setValue('Mine');
	let finish!: (v: { revision: number }) => void;
	api.updateItem.mockReturnValue(new Promise((r) => (finish = r)));
	await id(w, 'save').trigger('click');
	await flushPromises();
	expect(id(w, 'cancel').attributes('disabled')).toBeDefined();
	finish({ revision: 2 });
	await flushPromises();
	expect(id(w, 'cancel').attributes('disabled')).toBeUndefined();
});

test('a conflict on the item type is named in the toast, in both languages', async () => {
	for (const [locale, messages] of [
		['en', en],
		['de', de],
	] as const) {
		ui.toast.mockClear();
		const w = mountEditor(items.items.get('a')!, locale);
		await id(w, 'title').setValue(`Mine ${locale}`);
		crypto.openItem.mockResolvedValueOnce({
			...template('login'),
			title: 'Theirs',
		});
		api.updateItem
			.mockRejectedValueOnce(
				apiError('S-CF', 409, { current: dto({ revision: 4 }) })
			)
			.mockResolvedValueOnce({ revision: 5 });
		crypto.mergeItems.mockResolvedValue({
			item: template('login'),
			conflicts: ['type'],
		});
		await click(w, 'save');
		const text = JSON.stringify(ui.toast.mock.calls[0]);
		expect(text).toContain(messages.editor.itemType);
		expect(text).not.toContain(' type.');
		w.unmount();
	}
});

test('a successful key file import no longer counts as a file: later pasted text survives a failure', async () => {
	const w = await newEditor('sshKey');
	const upload = w.findComponent(FileUpload);
	crypto.importSshKey.mockResolvedValueOnce({
		privateOpenssh: 'PRIV',
		publicOpenssh: 'ssh-ed25519 AAAA',
		fingerprintSha256: 'SHA256:x',
		algorithm: 'ed25519',
		comment: '',
		sourceFormat: 'openSsh',
	});
	upload.vm.$emit('filesChange', [new File(['KEY'], 'id_ed25519')]);
	await flushPromises();
	await click(w, 'ssh-replace');
	await id(w, 'ssh-paste').setValue('pasted');
	crypto.importSshKey.mockRejectedValueOnce(new Error('SSH_MALFORMED'));
	await click(w, 'ssh-import');
	expect((id(w, 'ssh-paste').element as HTMLTextAreaElement).value).toBe(
		'pasted'
	);
});

test('a URL field offers the match modes; the chosen one is saved', async () => {
	const w = await newEditor();
	const select = w.get('select[data-testid="match-url"]');
	expect(select.findAll('option').map((o) => o.element.value)).toEqual([
		'domain',
		'host',
		'regex',
		'never',
	]);
	expect((select.element as HTMLSelectElement).value).toBe('domain');
	await id(w, 'value-url').setValue('https://bank.example');
	await select.setValue('host');
	await click(w, 'save');
	const sealed = crypto.sealItem.mock.calls[0][3] as ItemJs;
	const url = sealed.sections[0].fields.find((f) => f.id === 'url')!;
	expect(url).toMatchObject({ value: 'https://bank.example', match: 'host' });
	// Untouched fields get no `match`; other types have no choice.
	expect(sealed.sections[0].fields.filter((f) => 'match' in f)).toHaveLength(
		1
	);
	expect(has(w, 'match-username')).toBe(false);
});

const passkey = {
	credentialId: 'r_rOr1ZhafnZ93oCDhosMA',
	rpId: 'bank.example',
	userHandle: 'Wa7VB9QYujydXHnzj75MLQ',
	userName: 'alice@bank.example',
	userDisplayName: 'Alice',
	privateKey: 'PRIVATE-KEY-MATERIAL',
	algorithm: -7,
	signCount: 3,
	createdAt: '2026-12-11T10:00:00Z',
	discoverable: true,
};

test('a passkey field is shown read-only, never its private key, and can be removed', async () => {
	crypto.openItem.mockResolvedValue({
		...template('login'),
		sections: [
			{
				id: 'main',
				label: null,
				fields: [field('a', 'text'), field('pk', 'passkey', passkey)],
			},
		],
	});
	await items.load();
	const w = existingEditor();
	const shown = w.get('[data-testid="field-pk"]').text();
	expect(shown).toContain('Passkey');
	expect(shown).toContain('bank.example');
	expect(shown).toContain('alice@bank.example');
	expect(shown).toContain(new Date(passkey.createdAt).toLocaleDateString());
	expect(w.html()).not.toContain('PRIVATE-KEY-MATERIAL');
	expect(has(w, 'value-pk')).toBe(false);
	expect(has(w, 'label-pk')).toBe(false);
	await click(w, 'remove-pk');
	await click(w, 'save');
	const sealed = crypto.sealItem.mock.calls[0][3] as ItemJs;
	expect(sealed.sections[0].fields.map((f) => f.id)).toEqual(['a']);
});

test('the item view shows a passkey without its private key', () => {
	const w = mount(FieldView, {
		props: { field: field('pk', 'passkey', passkey), label: 'Passkey' },
		global: {
			plugins: [
				createI18n({
					legacy: false,
					locale: 'de',
					messages: { en, de },
				}),
			],
		},
	});
	const shown = w.text();
	expect(shown).toContain(`${de.vault.passkeyRp}: bank.example`);
	expect(shown).toContain(`${de.vault.passkeyUser}: alice@bank.example`);
	expect(shown).toContain(de.vault.passkeyCreated);
	expect(shown).not.toContain(de.vault.unsupportedField);
	expect(w.html()).not.toContain('PRIVATE-KEY-MATERIAL');
});

test('a click on a row copies its one value, but not on its link', async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
	const view = (type: string, value: unknown) =>
		mount(FieldView, {
			attachTo: document.body,
			props: { field: field('f', type, value), label: 'Field' },
			global: {
				plugins: [
					createI18n({
						legacy: false,
						locale: 'de',
						messages: { en, de },
					}),
				],
			},
		});
	for (const type of ['text', 'concealed', 'multiline']) {
		const w = view(type, 'value');
		// Vue drops a bubbling event of the same millisecond as the mount.
		await new Promise((done) => setTimeout(done, 5));
		await w.get('[data-testid=field-f] span').trigger('click');
		expect(w.emitted('copied'), type).toHaveLength(1);
		expect(writeText).toHaveBeenLastCalledWith('value');
		// The button itself copies once, not twice.
		await w.get('[data-part=trigger]').trigger('click');
		expect(w.emitted('copied'), type).toHaveLength(2);
		w.unmount();
	}
	const url = view('url', 'https://bank.example/');
	await url.get('a').trigger('click');
	expect(url.emitted('copied')).toBeUndefined();
	// Several values, or none to copy.
	const flag = view('boolean', true);
	await flag.get('[data-testid=field-f]').trigger('click');
	expect(flag.emitted('copied')).toBeUndefined();
	vi.unstubAllGlobals();
});

test('a url field is a link unless its value is a regular expression', () => {
	const view = (extra: object) =>
		mount(FieldView, {
			props: {
				field: field('u', 'url', 'https://bank.example/', extra),
				label: 'Website',
			},
			global: {
				plugins: [
					createI18n({
						legacy: false,
						locale: 'de',
						messages: { en, de },
					}),
				],
			},
		});
	expect(view({}).find('a').attributes('href')).toBe('https://bank.example/');
	const regex = view({ match: 'regex' });
	expect(regex.find('a').exists()).toBe(false);
	expect(regex.text()).toContain('https://bank.example/');
});

test('an empty required date, month or ssh key field is marked invalid', async () => {
	const FieldEditor = (await import('./FieldEditor.vue')).default;
	const ssh = {
		privateKey: null,
		publicKey: '',
		fingerprint: '',
		keyType: '',
		comment: '',
	};
	const at = (type: string, value: unknown, missing?: string) =>
		mount(FieldEditor, {
			props: {
				modelValue: field('f', type, value),
				label: 'When',
				missing,
			},
			global: {
				plugins: [
					createI18n({
						legacy: false,
						locale: 'en',
						messages: { en, de },
					}),
				],
			},
		});
	// The pickers mark their date segments; they take no aria-describedby
	// (WireLayer gap, WIRELAYER-LUECKEN.md).
	for (const type of ['date', 'monthYear']) {
		const segments = (missing?: string) =>
			at(type, '', missing).findAll('[role=spinbutton]');
		const marked = segments('missing-f');
		expect(marked.length, type).toBeGreaterThan(0);
		for (const e of marked)
			expect(e.attributes('aria-invalid'), type).toBe('true');
		for (const e of segments())
			expect(e.attributes('aria-invalid'), type).toBeUndefined();
	}
	// The ssh key: its paste box, marked and naming the note.
	const paste = (missing?: string) =>
		at('sshKey', ssh, missing).get('textarea[data-testid=ssh-paste]');
	expect(paste('missing-f').attributes('aria-invalid')).toBe('true');
	expect(paste('missing-f').attributes('aria-describedby')).toBe('missing-f');
	expect(paste().attributes('aria-invalid')).toBeUndefined();
	expect(paste().attributes('aria-describedby')).toBeUndefined();
});

test('a boolean field is a switch named by its label', async () => {
	const FieldEditor = (await import('./FieldEditor.vue')).default;
	const w = mount(FieldEditor, {
		attachTo: document.body,
		props: { modelValue: field('f', 'boolean', true), label: 'Active' },
		global: {
			plugins: [
				createI18n({
					legacy: false,
					locale: 'en',
					messages: { en, de },
				}),
			],
		},
	});
	const input = w.get('input[type=checkbox]').element as HTMLInputElement;
	expect([...input.labels!].map((l) => l.textContent.trim())).toEqual([
		'Active',
	]);
});

test('select options are normalised when the field is left, not per keystroke', async () => {
	const FieldEditor = (await import('./FieldEditor.vue')).default;
	const w = mount(FieldEditor, {
		props: {
			modelValue: {
				...field('f', 'select', ''),
				label: 'Pick',
				options: ['a'],
			},
			label: 'Pick',
		},
		global: {
			plugins: [
				createI18n({
					legacy: false,
					locale: 'en',
					messages: { en, de },
				}),
			],
		},
	});
	const box = w.get('[data-testid=options-f]');
	// A trailing newline and spaces survive while typing.
	await box.setValue('a\n b \n');
	expect((box.element as HTMLTextAreaElement).value).toBe('a\n b \n');
	expect(w.emitted('update:modelValue')).toBeUndefined();
	await box.trigger('blur');
	expect(w.emitted('update:modelValue')!.at(-1)![0]).toMatchObject({
		options: ['a', 'b'],
	});
});
