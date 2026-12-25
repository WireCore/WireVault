import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { DatePicker, Tooltip } from '@wirecore/wirelayer-vue';
import { de, en } from '../../locales';
import type * as Store from '@wirevault/client/stores/serviceAccounts';

const api = vi.hoisted(() => ({
	listServiceAccounts: vi.fn(),
	deleteServiceAccount: vi.fn(),
	revokeServiceToken: vi.fn(),
}));
const store = vi.hoisted(() => ({
	createServiceAccount: vi.fn<typeof Store.createServiceAccount>(),
	createServiceToken: vi.fn<typeof Store.createServiceToken>(),
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('@wirevault/client/lib/serviceAccountApi', () => api);
vi.mock('@wirevault/client/stores/serviceAccounts', () => store);
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('../../lib/reauth', () => ({ reauthenticate: vi.fn() }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn() },
}));

import ServiceAccounts from './ServiceAccounts.vue';
import { useOrgsStore } from '@wirevault/client/stores/orgs';

const TOKEN = 'wvs_0f8fad5b-d9cb-469f-a165-70867728950e_secretsecret';
const account = (over: object = {}) => ({
	id: 'sa1',
	memberId: 'm9',
	name: 'CI',
	createdAt: '2026-12-01T00:00:00Z',
	publicKey: 'AAAA',
	keyExposedAt: null,
	orgWrap: { orgKeyId: 1, envelope: 'wv1.x' },
	membershipKey: { keyId: 1, publicKey: 'BBBB' },
	tokens: [],
	...over,
});
// A local `YYYY-MM-DD` `days` from today, as the picker gives it.
function day(days: number) {
	const d = new Date();
	d.setDate(d.getDate() + days);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const dialog = () => document.querySelector('[role=dialog]');
const button = (label: string) =>
	[...dialog()!.querySelectorAll('button')].find(
		(b) => b.textContent.trim() === label
	)!;

async function mountIt(holdsOrgKey = true, locale = 'en') {
	useOrgsStore().openedOrgKey = vi.fn(() =>
		holdsOrgKey
			? { handle: 3, keyId: 1, publicKey: 'OOOO', envelope: 'og' }
			: undefined
	);
	const wrapper = mount(ServiceAccounts, {
		attachTo: document.body,
		props: { orgId: 'o1' },
		global: {
			plugins: [
				createI18n({
					legacy: false,
					locale,
					messages: { en, de },
				}),
			],
		},
	});
	await flushPromises();
	return wrapper;
}

beforeEach(() => {
	vi.resetAllMocks();
	document.body.innerHTML = '';
	setActivePinia(createPinia());
	Object.assign(navigator, {
		clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
	});
});

test('without the org key on this device a hint shows and nothing can be created', async () => {
	api.listServiceAccounts.mockResolvedValue([account()]);
	const wrapper = await mountIt(false);
	expect(wrapper.find('[data-testid=sa-no-org-key]').text()).toBe(
		en.orgs.serviceAccounts.noOrgKey
	);
	expect(de.orgs.serviceAccounts.noOrgKey).toContain(
		'Organisationsschlüssel'
	);
	expect(
		wrapper.find('[data-testid=sa-create]').attributes('disabled')
	).toBeDefined();
	expect(
		wrapper.find('[data-testid=sa-new-token]').attributes('disabled')
	).toBeDefined();
	const held = await mountIt(true);
	expect(held.find('[data-testid=sa-no-org-key]').exists()).toBe(false);
});

test('creating an account makes its first token, valid 90 days, and shows it once; closing without copying asks first', async () => {
	api.listServiceAccounts
		.mockResolvedValueOnce([])
		.mockResolvedValue([account()]);
	store.createServiceAccount.mockResolvedValue({
		id: 'sa1',
		memberId: 'm9',
		name: 'CI',
	});
	store.createServiceToken.mockResolvedValue(TOKEN);
	const wrapper = await mountIt();
	await wrapper.find('[data-testid=sa-create]').trigger('click');
	await flushPromises();
	const name = dialog()!.querySelector<HTMLInputElement>(
		'[data-testid=sa-name]'
	)!;
	name.value = ' CI ';
	name.dispatchEvent(new Event('input'));
	await flushPromises();
	button(en.orgs.serviceAccounts.create).click();
	await flushPromises();
	expect(store.createServiceAccount).toHaveBeenCalledWith('o1', 'CI');
	const [orgId, made, expiresAt] = store.createServiceToken.mock.calls[0];
	expect(orgId).toBe('o1');
	expect(made).toMatchObject({ id: 'sa1' });
	expect(expiresAt).toEqual(new Date(`${day(90)}T00:00:00`));

	expect(dialog()!.querySelector('[data-testid=sa-token]')!.textContent).toBe(
		TOKEN
	);
	expect(dialog()!.textContent).toContain(en.orgs.serviceAccounts.tokenOnce);
	expect(
		JSON.stringify({ ...localStorage, ...sessionStorage })
	).not.toContain(TOKEN);

	// Not copied: asks, and "back" keeps the token on screen.
	ui.confirm.mockResolvedValue(false);
	button(en.orgs.serviceAccounts.done).click();
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledWith(
		expect.objectContaining({
			title: en.orgs.serviceAccounts.notCopiedTitle,
		})
	);
	expect(de.orgs.serviceAccounts.notCopiedTitle).toBe(
		'Token nicht kopiert – wirklich schließen?'
	);
	expect(document.body.textContent).toContain(TOKEN);

	// Copied: closes without asking, and the token is gone.
	button(en.orgs.serviceAccounts.copy).click();
	await flushPromises();
	button(en.orgs.serviceAccounts.done).click();
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledTimes(1);
	expect(document.body.textContent).not.toContain(TOKEN);
	wrapper.unmount();

	// Once: a fresh panel does not know it.
	const again = await mountIt();
	expect(document.body.textContent).not.toContain(TOKEN);
	expect(again.find('[data-testid=sa-token]').exists()).toBe(false);
});

test('a refused clipboard write does not count as copied: closing still asks', async () => {
	api.listServiceAccounts
		.mockResolvedValueOnce([])
		.mockResolvedValue([account()]);
	store.createServiceAccount.mockResolvedValue({
		id: 'sa1',
		memberId: 'm9',
		name: 'CI',
	});
	store.createServiceToken.mockResolvedValue(TOKEN);
	Object.assign(navigator, {
		clipboard: {
			writeText: vi.fn().mockRejectedValue(new Error('denied')),
		},
	});
	const wrapper = await mountIt();
	await wrapper.find('[data-testid=sa-create]').trigger('click');
	await flushPromises();
	const name = dialog()!.querySelector<HTMLInputElement>(
		'[data-testid=sa-name]'
	)!;
	name.value = 'CI';
	name.dispatchEvent(new Event('input'));
	await flushPromises();
	button(en.orgs.serviceAccounts.create).click();
	await flushPromises();
	button(en.orgs.serviceAccounts.copy).click();
	await flushPromises();
	ui.confirm.mockResolvedValue(false);
	button(en.orgs.serviceAccounts.done).click();
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledTimes(1);
	wrapper.unmount();
});

test('the expiry is required: from tomorrow to a year ahead, 90 days by default', async () => {
	api.listServiceAccounts.mockResolvedValue([account()]);
	store.createServiceToken.mockResolvedValue(TOKEN);
	const wrapper = await mountIt();
	await wrapper.find('[data-testid=sa-new-token]').trigger('click');
	await flushPromises();
	const picker = wrapper.findComponent(DatePicker);
	// A generic component: its props are untyped here.
	const props = () => picker.props() as Record<string, unknown>;
	expect(props().min).toBe(day(1));
	expect(props().max).toBe(day(365));
	expect(props().modelValue).toBe(day(90));
	expect(props().required).toBe(true);

	for (const out of [day(366), day(0), null]) {
		picker.vm.$emit('update:modelValue', out);
		await flushPromises();
		button(en.orgs.serviceAccounts.newToken).click();
		await flushPromises();
		expect(
			dialog()!.querySelector('[data-testid=sa-error]')!.textContent
		).toBe(en.orgs.serviceAccounts.expiryInvalid);
	}
	expect(store.createServiceToken).not.toHaveBeenCalled();

	picker.vm.$emit('update:modelValue', day(365));
	await flushPromises();
	button(en.orgs.serviceAccounts.newToken).click();
	await flushPromises();
	expect(store.createServiceToken).toHaveBeenCalledWith(
		'o1',
		expect.objectContaining({ id: 'sa1' }),
		new Date(`${day(365)}T00:00:00`)
	);
	expect(store.createServiceAccount).not.toHaveBeenCalled();
});

test('an account whose key a departed manager could open recommends recreating it, and says why', async () => {
	api.listServiceAccounts.mockResolvedValue([
		account({ keyExposedAt: '2026-12-10T00:00:00Z' }),
		account({ id: 'sa2', name: 'Deploy' }),
	]);
	const wrapper = await mountIt();
	const flagged = wrapper.find('[data-testid=sa-sa1]');
	expect(flagged.find('[data-testid=sa-exposed]').text()).toBe(
		en.orgs.serviceAccounts.exposed
	);
	expect(de.orgs.serviceAccounts.exposed).toBe('Neu anlegen empfohlen');
	const tip = wrapper.findComponent(Tooltip);
	expect(tip.props('content')).toBe(en.orgs.serviceAccounts.exposedHint);
	expect(de.orgs.serviceAccounts.exposedHint).toContain('verlassen');
	expect(
		wrapper.find('[data-testid=sa-sa2] [data-testid=sa-exposed]').exists()
	).toBe(false);
});

test('an account without tokens says so, not "revoked"; token dates follow the app language', async () => {
	api.listServiceAccounts.mockResolvedValue([
		account({ id: 'none' }),
		account({
			id: 'one',
			memberId: 'm8',
			tokens: [
				{
					id: 't1',
					name: null,
					expiresAt: '2099-03-14T12:00:00Z',
					revokedAt: null,
				},
			],
		}),
	]);
	const wrapper = await mountIt(true, 'de');
	const none = wrapper.get('[data-testid=sa-none]').text();
	expect(none).toContain(de.orgs.serviceAccounts.noTokens);
	expect(none).not.toContain(de.orgs.serviceAccounts.revoked);
	expect(wrapper.get('[data-testid=sa-token-t1]').text()).toContain(
		new Date('2099-03-14T12:00:00Z').toLocaleDateString('de')
	);
});

test('tokens show their state; revoking a live one asks first, and the audit names the actions', async () => {
	const future = new Date(Date.now() + 86_400_000).toISOString();
	api.listServiceAccounts.mockResolvedValue([
		account({
			tokens: [
				{
					id: 't-live',
					name: null,
					expiresAt: future,
					revokedAt: null,
				},
				{
					id: 't-old',
					name: 'old',
					expiresAt: '2026-01-01T00:00:00Z',
					revokedAt: null,
				},
				{
					id: 't-gone',
					name: 'gone',
					expiresAt: future,
					revokedAt: '2026-12-01T00:00:00Z',
				},
			],
		}),
	]);
	api.revokeServiceToken.mockResolvedValue(undefined);
	ui.confirm.mockResolvedValue(true);
	const wrapper = await mountIt();
	expect(wrapper.find('[data-testid=sa-token-t-old]').text()).toContain(
		en.orgs.serviceAccounts.expired
	);
	expect(wrapper.find('[data-testid=sa-token-t-gone]').text()).toContain(
		en.orgs.serviceAccounts.revoked
	);
	expect(wrapper.findAll('[data-testid=sa-revoke]')).toHaveLength(1);
	await wrapper
		.find('[data-testid=sa-token-t-live] [data-testid=sa-revoke]')
		.trigger('click');
	await flushPromises();
	expect(api.revokeServiceToken).toHaveBeenCalledWith('o1', 'sa1', 't-live');
	const actions = [
		'service_account_create',
		'service_account_delete',
		'service_account_token_create',
		'service_account_token_revoke',
	];
	expect(Object.keys(en.orgs.audit)).toEqual(expect.arrayContaining(actions));
	expect(Object.keys(de.orgs.audit)).toEqual(expect.arrayContaining(actions));
	const codes = ['SA-RO', 'SA-TOK', 'SA-LIM', 'SA-NF'];
	expect(Object.keys(en.errors)).toEqual(expect.arrayContaining(codes));
	expect(Object.keys(de.errors)).toEqual(expect.arrayContaining(codes));
});
