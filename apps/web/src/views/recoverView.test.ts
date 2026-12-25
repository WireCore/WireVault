import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount, type DOMWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { en } from '../locales';

const keys = vi.hoisted(() => ({ getMyKeys: vi.fn() }));
const api = vi.hoisted(() => ({
	recoveryOrgs: vi.fn(),
	listRequests: vi.fn(),
	deleteRequest: vi.fn(),
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('@wirevault/client/lib/keysApi', () => keys);
vi.mock('@wirevault/client/lib/recoveryApi', () => api);
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('../lib/reauth', () => ({ reauthenticate: vi.fn() }));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: {
		lockAll: vi.fn(),
		fingerprint: vi.fn(async () => 'aaaa bbbb'),
	},
}));

import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
import RecoveryBanner from '../components/vault/RecoveryBanner.vue';
import RecoveryRequests from '../components/org/RecoveryRequests.vue';
import RecoverView from './RecoverView.vue';
import RecoveryWaitView from './RecoveryWaitView.vue';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { useRecoveryStore } from '@wirevault/client/stores/recovery';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

const STRONG = 'correct horse battery staple 42!';
const apiError = (code: string, status: number) =>
	Object.assign(new Error(code), { code, status });
const orgEntry = (orgId: string, name: string, request: object | null) => ({
	orgId,
	name,
	orgKey: { keyId: 1, publicKey: 'AAAA' },
	request,
});

async function mountIt(component: object, props: object = {}) {
	const page = { template: '<div />' };
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/recover', name: 'recover', component: page },
			{ path: '/unlock', name: 'unlock', component: page },
			{
				path: '/recovery-codes',
				name: 'recovery-codes',
				component: page,
			},
			{ path: '/recovery-wait', name: 'recovery-wait', component: page },
		],
	});
	await router.push('/recover');
	const wrapper = mount(component, {
		props,
		attachTo: document.body,
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	await flushPromises();
	return { wrapper, router };
}

const button = (buttons: DOMWrapper<Element>[], text: string) =>
	buttons.find((b) => b.text() === text);

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	document.body.innerHTML = '';
	useSessionStore().user = { id: 'me', email: 'me@x.y', name: 'Me' };
	localStorage.clear();
	vi.mocked(cryptoApi.fingerprint).mockResolvedValue('aaaa bbbb');
});
afterEach(() => vi.useRealTimers());

// Member: RecoverView

test('the org path shows only with recovery orgs and sends the chosen orgs, then the codes', async () => {
	api.recoveryOrgs.mockResolvedValue([]);
	let { wrapper } = await mountIt(RecoverView);
	expect(
		button(wrapper.findAll('button'), en.recovery.throughOrg)
	).toBeUndefined();
	wrapper.unmount();

	api.recoveryOrgs.mockResolvedValue([
		orgEntry('o1', 'Acme', null),
		orgEntry('o2', 'Beta', null),
	]);
	const mounted = await mountIt(RecoverView);
	wrapper = mounted.wrapper;
	// One switch with a name, in both modes.
	const group = () =>
		wrapper.findAll(`[role=group][aria-label="${en.recovery.method}"]`);
	expect(group()).toHaveLength(1);
	const request = vi
		.fn()
		.mockRejectedValueOnce(apiError('A-RA', 403))
		.mockResolvedValue(undefined);
	useRecoveryStore().requestThroughOrgs = request;
	await button(wrapper.findAll('button'), en.recovery.throughOrg)!.trigger(
		'click'
	);
	expect(wrapper.text()).toContain(en.recovery.lockedHint);
	expect(group()).toHaveLength(1);
	expect(wrapper.text()).toContain('Acme');
	// Beta is not chosen.
	await wrapper.findAll('input[type=checkbox]')[1].trigger('click');
	const passwords = wrapper.findAll('input[type=password]');
	await passwords[0].setValue(STRONG);
	await passwords[1].setValue(STRONG);
	await wrapper.find('form').trigger('submit');
	await flushPromises();

	// A-RA: the login password, then the same request again.
	wrapper.findComponent(ReauthPrompt).vm.$emit('done');
	await flushPromises();
	expect(request.mock.calls).toEqual([
		[STRONG, ['o1']],
		[STRONG, ['o1']],
	]);
	expect(mounted.router.currentRoute.value.name).toBe('recovery-codes');
	expect(mounted.router.currentRoute.value.query.to).toBe('/recovery-wait');
});

// Member: RecoveryWaitView

const OWN = 'AwM='; // [3, 3]
const ownKey = (keyId = 3, publicKey = OWN) =>
	localStorage.setItem(
		'wirevault.recoveryKey.me',
		JSON.stringify({ keyId, publicKey })
	);
const waiting = (publicKey = OWN) => ({
	keyId: 2,
	publicKey: new Uint8Array(32),
	pending: { keyId: 3, publicKey, createdAt: '' },
});

test('the wait view shows the fingerprint of the key this device generated, polls and moves to unlock when it became active', async () => {
	vi.useFakeTimers();
	ownKey();
	keys.getMyKeys.mockResolvedValue(waiting());
	api.recoveryOrgs.mockResolvedValue([
		orgEntry('o1', 'Acme', { id: 'r', userKeyId: 3, createdAt: '' }),
		orgEntry('o2', 'Beta', null),
	]);
	const { wrapper, router } = await mountIt(RecoveryWaitView);
	expect(wrapper.get('[data-testid=fingerprint]').text()).toBe('aaaa bbbb');
	expect(cryptoApi.fingerprint).toHaveBeenCalledWith(new Uint8Array([3, 3]));
	const states = wrapper.findAll('[data-testid=recovery-org]');
	expect(states[0].text()).toContain(en.recovery.requested);
	expect(states[1].text()).toContain(en.recovery.notRequested);

	// Still waiting after 30 s.
	await vi.advanceTimersByTimeAsync(30_000);
	expect(keys.getMyKeys).toHaveBeenCalledTimes(2);
	expect(router.currentRoute.value.name).toBe('recover');

	keys.getMyKeys.mockResolvedValue({
		keyId: 3,
		publicKey: new Uint8Array([3, 3]),
		pending: null,
	});
	await vi.advanceTimersByTimeAsync(30_000);
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('unlock');
	expect(router.currentRoute.value.query.recovered).toBe('1');
	// Active now: the stored key is no longer needed.
	expect(useRecoveryStore().ownPendingKey()).toBeNull();
	wrapper.unmount();
});

test('a server key that differs from the generated one shows the warning and no fingerprint', async () => {
	ownKey();
	keys.getMyKeys.mockResolvedValue(waiting('BAQ='));
	api.recoveryOrgs.mockResolvedValue([orgEntry('o2', 'Beta', null)]);
	const { wrapper } = await mountIt(RecoveryWaitView);
	expect(wrapper.get('[data-testid=key-mismatch]').text()).toBe(
		en.recovery.keyMismatch
	);
	expect(wrapper.find('[data-testid=fingerprint]').exists()).toBe(false);
	expect(
		button(wrapper.findAll('button'), en.recovery.retry)
	).toBeUndefined();
	wrapper.unmount();

	// Approved for a key that is not this device's: no unlock, the warning.
	keys.getMyKeys.mockResolvedValue({
		keyId: 3,
		publicKey: new Uint8Array([4, 4]),
		pending: null,
	});
	const again = await mountIt(RecoveryWaitView);
	expect(again.wrapper.find('[data-testid=key-mismatch]').exists()).toBe(
		true
	);
	expect(again.router.currentRoute.value.name).toBe('recover');
	again.wrapper.unmount();
});

test('without a stored key the wait view shows the hint to compare on the other device, no fingerprint', async () => {
	keys.getMyKeys.mockResolvedValue(waiting());
	api.recoveryOrgs.mockResolvedValue([]);
	const { wrapper } = await mountIt(RecoveryWaitView);
	expect(wrapper.text()).toContain(en.recovery.otherDevice);
	expect(wrapper.find('[data-testid=fingerprint]').exists()).toBe(false);
	wrapper.unmount();
});

test('a device that could not store its key says so instead of sending to another device', async () => {
	keys.getMyKeys.mockResolvedValue(waiting());
	api.recoveryOrgs.mockResolvedValue([]);
	useRecoveryStore().keyNotStored = true;
	const { wrapper } = await mountIt(RecoveryWaitView);
	expect(wrapper.get('[data-testid=key-not-stored]').text()).toBe(
		en.recovery.keyNotStored
	);
	expect(wrapper.text()).not.toContain(en.recovery.otherDevice);
	wrapper.unmount();
});

test('a poll without keys keeps the last state and the own key, and shows an error', async () => {
	vi.useFakeTimers();
	ownKey();
	keys.getMyKeys.mockResolvedValue(waiting());
	api.recoveryOrgs.mockResolvedValue([]);
	const { wrapper } = await mountIt(RecoveryWaitView);
	expect(wrapper.find('[data-testid=fingerprint]').exists()).toBe(true);
	keys.getMyKeys.mockResolvedValue(null);
	await vi.advanceTimersByTimeAsync(30_000);
	await flushPromises();
	expect(wrapper.text()).toContain(en.errors.generic);
	expect(wrapper.find('[data-testid=fingerprint]').exists()).toBe(true);
	expect(useRecoveryStore().ownPendingKey()).toEqual({
		keyId: 3,
		publicKey: OWN,
	});
	wrapper.unmount();
});

test('a failed request shows its reason and can be asked again, with the login password on A-RA', async () => {
	ownKey();
	keys.getMyKeys.mockResolvedValue(waiting());
	api.recoveryOrgs.mockResolvedValue([orgEntry('o2', 'Beta', null)]);
	const recovery = useRecoveryStore();
	recovery.requestErrors = new Map([['o2', apiError('RL', 429)]]);
	const retry = vi
		.fn()
		.mockRejectedValueOnce(apiError('A-RA', 403))
		.mockResolvedValue(undefined);
	recovery.retryRequest = retry;
	const { wrapper } = await mountIt(RecoveryWaitView);
	expect(wrapper.get('[data-testid=recovery-org]').text()).toContain(
		en.errors.RL
	);
	await button(wrapper.findAll('button'), en.recovery.retry)!.trigger(
		'click'
	);
	await flushPromises();
	wrapper.findComponent(ReauthPrompt).vm.$emit('done');
	await flushPromises();
	expect(retry.mock.calls).toEqual([['o2'], ['o2']]);
	expect(wrapper.findComponent(ReauthPrompt).exists()).toBe(false);
	wrapper.unmount();
});

test('the wait view says so when no key is pending, and forgets a cancelled key', async () => {
	ownKey();
	// No keys and nothing seen: not taken for an approval.
	keys.getMyKeys.mockResolvedValue(null);
	api.recoveryOrgs.mockResolvedValue([]);
	let { wrapper, router } = await mountIt(RecoveryWaitView);
	expect(router.currentRoute.value.name).toBe('recover');
	wrapper.unmount();

	keys.getMyKeys.mockResolvedValue({
		keyId: 2,
		publicKey: new Uint8Array(32),
		pending: null,
	});
	({ wrapper, router } = await mountIt(RecoveryWaitView));
	expect(wrapper.text()).toContain(en.recovery.noPending);
	expect(router.currentRoute.value.name).toBe('recover');
	expect(useRecoveryStore().ownPendingKey()).toBeNull();
	wrapper.unmount();
});

// Member: banner after unlocking with the old key

test('the banner shows while unlocked with a pending key; cancel deletes the pending key', async () => {
	const recovery = useRecoveryStore();
	const vault = useVaultStore();
	const { wrapper } = await mountIt(RecoveryBanner);
	expect(wrapper.text()).toBe('');

	vault.status = 'unlocked';
	recovery.pending = { keyId: 3, publicKey: 'AwM=', createdAt: '' };
	recovery.cancelPending = vi.fn(async () => {
		recovery.pending = null;
	});
	await flushPromises();
	expect(wrapper.text()).toContain(en.recovery.banner);
	await button(wrapper.findAll('button'), en.recovery.cancel)!.trigger(
		'click'
	);
	await flushPromises();
	expect(recovery.cancelPending).toHaveBeenCalledOnce();
	expect(wrapper.text()).toBe('');
});

// Admin: RecoveryRequests

const listedMember = (memberId: string, userId: string) => ({
	memberId,
	userId,
	name: userId,
	email: `${userId}@x.y`,
	role: 'member',
	joinedAt: '',
	key: { keyId: 1, publicKey: 'BBBB' },
	orgKeyGranted: false,
	recovery: true,
});
const requestOf = (id: string, memberId: string, userId: string) => ({
	id,
	memberId,
	userId,
	name: userId === 'me' ? 'Me' : 'Bob',
	email: `${userId}@x.y`,
	createdAt: '2026-12-10T10:00:00Z',
	userKey: { keyId: 3, publicKey: 'CCCC' },
	membershipKey: { keyId: 1, publicKey: 'BBBB' },
	recovery: { orgKeyId: 1, envelope: 'e' },
});

test('approval is not offered for the own request; approve asks first and passes the listed member', async () => {
	const members = [listedMember('m1', 'me'), listedMember('m2', 'u2')];
	api.listRequests.mockResolvedValue([
		requestOf('r1', 'm1', 'me'),
		requestOf('r2', 'm2', 'u2'),
	]);
	const recovery = useRecoveryStore();
	recovery.approve = vi.fn().mockResolvedValue(undefined);
	const { wrapper } = await mountIt(RecoveryRequests, {
		orgId: 'o1',
		members,
		userId: 'me',
	});
	const rows = wrapper.findAll('[data-testid=recovery-request]');
	expect(rows).toHaveLength(2);
	expect(rows[0].text()).not.toContain(en.recovery.approve);
	expect(rows[0].text()).not.toContain(en.recovery.reject);
	expect(rows[1].text()).toContain('u2@x.y');
	expect(rows[1].find('[data-testid=fingerprint]').exists()).toBe(true);

	ui.confirm.mockResolvedValueOnce(false);
	await button(rows[1].findAll('button'), en.recovery.approve)!.trigger(
		'click'
	);
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledWith(
		expect.objectContaining({
			description: en.recovery.approveBody.replace('{name}', 'Bob'),
		})
	);
	expect(recovery.approve).not.toHaveBeenCalled();

	ui.confirm.mockResolvedValueOnce(true);
	await button(rows[1].findAll('button'), en.recovery.approve)!.trigger(
		'click'
	);
	await flushPromises();
	expect(recovery.approve).toHaveBeenCalledWith(
		'o1',
		requestOf('r2', 'm2', 'u2'),
		members[1]
	);
	// The list loads again.
	expect(api.listRequests).toHaveBeenCalledTimes(2);
});

test('a mismatch on approve shows "data does not match"; reject deletes the request', async () => {
	api.listRequests.mockResolvedValue([requestOf('r2', 'm2', 'u2')]);
	api.deleteRequest.mockResolvedValue(undefined);
	ui.confirm.mockResolvedValue(true);
	const recovery = useRecoveryStore();
	recovery.approve = vi
		.fn()
		.mockRejectedValue(new Error('RECOVERY_MISMATCH'));
	const { wrapper } = await mountIt(RecoveryRequests, {
		orgId: 'o1',
		members: [listedMember('m2', 'u2')],
		userId: 'me',
	});
	await button(wrapper.findAll('button'), en.recovery.approve)!.trigger(
		'click'
	);
	await flushPromises();
	expect(wrapper.text()).toContain(en.errors.RECOVERY_MISMATCH);

	await button(wrapper.findAll('button'), en.recovery.reject)!.trigger(
		'click'
	);
	await flushPromises();
	expect(api.deleteRequest).toHaveBeenCalledWith('r2');
});
