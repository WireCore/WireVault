import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import en from '../locales/en.json';
import de from '../locales/de.json';

const auth = vi.hoisted(() => ({
	organization: { getInvitation: vi.fn(), acceptInvitation: vi.fn() },
	signUp: { email: vi.fn() },
	signIn: { email: vi.fn() },
	signOut: vi.fn(),
	getSession: vi.fn(),
}));
vi.mock('../lib/authClient', () => ({ authClient: auth }));
vi.mock('../lib/keysApi', () => ({}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: { lockAll: vi.fn() } }));

import OrgInviteView from './OrgInviteView.vue';
import OrgsView from './OrgsView.vue';
import { useItemsStore } from '../stores/items';
import { useOrgsStore } from '../stores/orgs';
import { useSessionStore } from '../stores/session';

const pages = ['home', 'login'].map((name) => ({
	path: `/${name}`,
	name,
	component: { template: '<div />' },
}));

async function mountView(view: object, url: string) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			...pages,
			{ path: '/orgs', name: 'orgs', component: view },
			{
				path: '/orgs/:orgId',
				name: 'org',
				component: { template: '<div />' },
			},
			{
				path: '/invite/org/:invitationId',
				name: 'org-invite',
				component: view,
			},
		],
	});
	await router.push(url);
	const wrapper = mount(view, {
		global: {
			plugins: [
				router,
				createI18n({
					legacy: false,
					locale: 'en',
					messages: { en, de },
				}),
			],
		},
	});
	await flushPromises();
	return { wrapper, router };
}

const invitation = {
	organizationId: 'o1',
	organizationName: 'Acme',
	role: 'admin',
	email: 'me@x.y',
	status: 'pending',
};

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useItemsStore().load = vi.fn().mockResolvedValue(undefined);
});

test('signed out: the invite page offers register with the invitation id, and sign in', async () => {
	auth.signUp.email.mockResolvedValue({ data: {}, error: null });
	auth.getSession.mockResolvedValue({ data: null });
	vi.stubGlobal(
		'fetch',
		vi.fn(
			async () =>
				new Response(
					JSON.stringify({ registration: 'invite', mail: false })
				)
		)
	);
	const { wrapper } = await mountView(
		OrgInviteView,
		'/invite/org/inv1?email=me@x.y'
	);
	const input = wrapper.find('input[type=email]');
	expect((input.element as HTMLInputElement).value).toBe('me@x.y');
	expect(input.attributes('disabled')).toBeDefined();
	await wrapper
		.find('input[type=password]')
		.setValue('a long login password');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(auth.signUp.email).toHaveBeenCalledWith(
		expect.objectContaining({ email: 'me@x.y', orgInvitationId: 'inv1' })
	);
	await wrapper.find('[data-testid=invite-switch]').trigger('click');
	expect(wrapper.text()).toContain(en.auth.loginSubmit);
});

test('signed in and unlocked: shows org, role and the compare hint, joining accepts and syncs', async () => {
	useSessionStore().user = { id: 'u', email: 'me@x.y' };
	auth.organization.getInvitation.mockResolvedValue({
		data: invitation,
		error: null,
	});
	auth.organization.acceptInvitation.mockResolvedValue({
		data: {},
		error: null,
	});
	const { wrapper, router } = await mountView(
		OrgInviteView,
		'/invite/org/inv1'
	);
	expect(auth.organization.getInvitation).toHaveBeenCalledWith({
		query: { id: 'inv1' },
	});
	const text = wrapper.find('[data-testid=invite-summary]').text();
	expect(text).toContain('Acme');
	expect(text).toContain('Admin');
	expect(wrapper.text()).toContain(en.orgs.joinCompare);
	await wrapper.find('[data-testid=invite-join]').trigger('click');
	await flushPromises();
	expect(auth.organization.acceptInvitation).toHaveBeenCalledWith({
		invitationId: 'inv1',
	});
	expect(useItemsStore().load).toHaveBeenCalled();
	expect(router.currentRoute.value.path).toBe('/orgs/o1');
});

test('signed in with another address: a clear message with sign out', async () => {
	useSessionStore().user = { id: 'u', email: 'other@x.y' };
	auth.organization.getInvitation.mockResolvedValue({
		data: null,
		error: {
			status: 403,
			code: 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION',
		},
	});
	auth.signOut.mockResolvedValue({});
	const { wrapper } = await mountView(OrgInviteView, '/invite/org/inv1');
	expect(wrapper.find('[data-testid=invite-wrong]').text()).toContain(
		'other@x.y'
	);
	expect(wrapper.find('[data-testid=invite-join]').exists()).toBe(false);
	await wrapper
		.findAll('button')
		.find((b) => b.text() === en.settings.signOut)!
		.trigger('click');
	await flushPromises();
	expect(auth.signOut).toHaveBeenCalled();
	expect(useSessionStore().user).toBeNull();
});

test('an unknown or used invitation is invalid', async () => {
	useSessionStore().user = { id: 'u', email: 'me@x.y' };
	auth.organization.getInvitation.mockResolvedValue({
		data: null,
		error: { status: 400, code: 'INVITATION_NOT_FOUND' },
	});
	const { wrapper } = await mountView(OrgInviteView, '/invite/org/inv1');
	expect(wrapper.find('[data-testid=invite-invalid]').text()).toBe(
		en.errors['I-IV']
	);
});

test('the org list shows roles and status; creating goes to the new org', async () => {
	useSessionStore().user = { id: 'u', email: 'me@x.y' };
	const orgs = useOrgsStore();
	orgs.createOrg = vi.fn().mockResolvedValue('o9');
	Object.defineProperty(orgs, 'orgs', {
		value: [{ id: 'o1', name: 'Acme', role: 'member', status: 'ready' }],
	});
	const { wrapper, router } = await mountView(OrgsView, '/orgs');
	expect(wrapper.find('[data-testid=org-o1]').text()).toContain('Acme');
	await wrapper.find('[data-testid=org-name]').setValue('New one');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(orgs.createOrg).toHaveBeenCalledWith('New one');
	expect(router.currentRoute.value.path).toBe('/orgs/o9');
});
