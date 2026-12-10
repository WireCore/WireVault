import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount, type DOMWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import en from '../locales/en.json';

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
vi.mock('../lib/keysApi', () => keys);
vi.mock('../lib/recoveryApi', () => api);
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('../lib/reauth', () => ({ reauthenticate: vi.fn() }));
vi.mock('../crypto/cryptoApi', () => ({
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
import { useRecoveryStore } from '../stores/recovery';
import { useSessionStore } from '../stores/session';
import { useVaultStore } from '../stores/vault';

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
	const request = vi
		.fn()
		.mockRejectedValueOnce(apiError('A-RA', 403))
		.mockResolvedValue(undefined);
	useRecoveryStore().requestThroughOrgs = request;
	await button(wrapper.findAll('button'), en.recovery.throughOrg)!.trigger(
		'click'
	);
	expect(wrapper.text()).toContain(en.recovery.lockedHint);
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

test('the wait view polls and moves to unlock when the pending key became active', async () => {
	vi.useFakeTimers();
	keys.getMyKeys.mockResolvedValue({
		keyId: 2,
		pending: { keyId: 3, publicKey: 'AwM=', createdAt: '' },
	});
	api.recoveryOrgs.mockResolvedValue([
		orgEntry('o1', 'Acme', { id: 'r', userKeyId: 3, createdAt: '' }),
		orgEntry('o2', 'Beta', null),
	]);
	const { wrapper, router } = await mountIt(RecoveryWaitView);
	expect(wrapper.get('[data-testid=fingerprint]').text()).toBe('aaaa bbbb');
	const states = wrapper.findAll('[data-testid=recovery-org]');
	expect(states[0].text()).toContain(en.recovery.requested);
	expect(states[1].text()).toContain(en.recovery.notRequested);

	// Still waiting after 30 s.
	await vi.advanceTimersByTimeAsync(30_000);
	expect(keys.getMyKeys).toHaveBeenCalledTimes(2);
	expect(router.currentRoute.value.name).toBe('recover');

	keys.getMyKeys.mockResolvedValue({ keyId: 3, pending: null });
	await vi.advanceTimersByTimeAsync(30_000);
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('unlock');
	expect(router.currentRoute.value.query.recovered).toBe('1');
	wrapper.unmount();
});

test('the wait view says so when no key is pending', async () => {
	keys.getMyKeys.mockResolvedValue({ keyId: 2, pending: null });
	api.recoveryOrgs.mockResolvedValue([]);
	const { wrapper } = await mountIt(RecoveryWaitView);
	expect(wrapper.text()).toContain(en.recovery.noPending);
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
