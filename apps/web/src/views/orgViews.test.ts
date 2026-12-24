import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { de, en } from '../locales';

const orgApi = vi.hoisted(() => ({ getOrgInvitation: vi.fn() }));
const auth = vi.hoisted(() => ({
	organization: { acceptInvitation: vi.fn() },
	signUp: { email: vi.fn() },
	signIn: { email: vi.fn() },
	signOut: vi.fn(),
	getSession: vi.fn(),
}));
vi.mock('@wirevault/client/lib/orgApi', () => orgApi);
vi.mock('../lib/authClient', () => ({ authClient: auth }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: {
		lockAll: vi.fn(),
		fingerprint: vi.fn(
			async () => 'aaaa bbbb cccc dddd eeee ffff 0000 1111'
		),
	},
}));

import OrgInviteView from './OrgInviteView.vue';
import OrgsView from './OrgsView.vue';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';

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
			// The create form is a dialog: render it in place.
			stubs: {
				AppFrame: { template: '<div><slot /></div>' },
				teleport: true,
			},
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

const lookup = {
	orgName: 'Acme',
	role: 'admin',
	email: 'me@x.y',
	expiresAt: '2030-01-01T00:00:00Z',
	orgKey: { keyId: 1, publicKey: 'AAAA' },
};
const gone = Object.assign(new Error('I-IV'), { code: 'I-IV', status: 404 });

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useItemsStore().load = vi.fn().mockResolvedValue(undefined);
});

test('signed out: the lookup fills and locks the email, shows the org key fingerprint, and sign-up carries the invitation id', async () => {
	orgApi.getOrgInvitation.mockResolvedValue(lookup);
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
	const { wrapper } = await mountView(OrgInviteView, '/invite/org/inv1');
	expect(orgApi.getOrgInvitation).toHaveBeenCalledWith('inv1');
	expect(wrapper.find('[data-testid=invite-summary]').text()).toContain(
		'Acme'
	);
	expect(wrapper.find('[data-testid=fingerprint]').text()).toContain(
		'aaaa bbbb'
	);
	expect(wrapper.text()).toContain(en.orgs.joinCompare);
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

test('a keyless organisation says that its keys are not set up yet', async () => {
	orgApi.getOrgInvitation.mockResolvedValue({ ...lookup, orgKey: null });
	auth.getSession.mockResolvedValue({ data: null });
	const { wrapper } = await mountView(OrgInviteView, '/invite/org/inv1');
	expect(wrapper.find('[data-testid=fingerprint]').exists()).toBe(false);
	expect(wrapper.text()).toContain(en.orgs.joinNoKeys);
});

test('an unknown, used or expired invitation (404 I-IV) is invalid, signed out or in', async () => {
	orgApi.getOrgInvitation.mockRejectedValue(gone);
	const out = await mountView(OrgInviteView, '/invite/org/inv1');
	expect(out.wrapper.find('[data-testid=invite-invalid]').text()).toContain(
		en.auth.inviteInvalidBody
	);
	expect(out.wrapper.find('form').exists()).toBe(false);
	useSessionStore().user = { id: 'u', email: 'me@x.y' };
	const signedIn = await mountView(OrgInviteView, '/invite/org/inv1');
	expect(signedIn.wrapper.find('[data-testid=invite-invalid]').exists()).toBe(
		true
	);
});

test('signed in and unlocked: shows org, role and the compare hint, joining accepts and syncs', async () => {
	useSessionStore().user = { id: 'u', email: 'ME@x.y' };
	orgApi.getOrgInvitation.mockResolvedValue(lookup);
	auth.organization.acceptInvitation.mockResolvedValue({
		data: { member: { organizationId: 'o1' } },
		error: null,
	});
	const { wrapper, router } = await mountView(
		OrgInviteView,
		'/invite/org/inv1'
	);
	const text = wrapper.find('[data-testid=invite-summary]').text();
	expect(text).toContain('Acme');
	expect(text).toContain('Admin');
	expect(wrapper.text()).toContain(en.orgs.joinCompare);
	expect(wrapper.find('[data-testid=fingerprint]').text()).toContain(
		'aaaa bbbb'
	);
	await wrapper.find('[data-testid=invite-join]').trigger('click');
	await flushPromises();
	expect(auth.organization.acceptInvitation).toHaveBeenCalledWith({
		invitationId: 'inv1',
	});
	expect(useItemsStore().load).toHaveBeenCalled();
	expect(router.currentRoute.value.path).toBe('/orgs/o1');
});

test('a failing sync after a successful accept does not report a failed join', async () => {
	useSessionStore().user = { id: 'u', email: 'me@x.y' };
	orgApi.getOrgInvitation.mockResolvedValue({ ...lookup, orgId: 'o1' });
	auth.organization.acceptInvitation.mockResolvedValue({
		data: { member: { organizationId: 'o1' } },
		error: null,
	});
	useItemsStore().load = vi.fn().mockRejectedValue(new Error('network'));
	const { wrapper, router } = await mountView(
		OrgInviteView,
		'/invite/org/inv1'
	);
	await wrapper.find('[data-testid=invite-join]').trigger('click');
	await flushPromises();
	expect(router.currentRoute.value.path).toBe('/orgs/o1');
});

test('signed in with another address: a clear message with sign out, known before joining', async () => {
	useSessionStore().user = { id: 'u', email: 'other@x.y' };
	orgApi.getOrgInvitation.mockResolvedValue(lookup);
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

test('the org list shows roles and status; creating goes to the new org', async () => {
	useSessionStore().user = { id: 'u', email: 'me@x.y' };
	const orgs = useOrgsStore();
	orgs.createOrg = vi.fn().mockResolvedValue('o9');
	Object.defineProperty(orgs, 'orgs', {
		value: [{ id: 'o1', name: 'Acme', role: 'member', status: 'ready' }],
	});
	const { wrapper, router } = await mountView(OrgsView, '/orgs');
	expect(wrapper.find('[data-testid=org-o1]').text()).toContain('Acme');
	await wrapper.get('[data-testid=org-new]').trigger('click');
	await wrapper.find('[data-testid=org-name]').setValue('New one');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(orgs.createOrg).toHaveBeenCalledWith('New one');
	expect(router.currentRoute.value.path).toBe('/orgs/o9');
});

test('a failed create shows its error inside the dialog and keeps it open', async () => {
	useSessionStore().user = { id: 'u', email: 'me@x.y' };
	const orgs = useOrgsStore();
	orgs.createOrg = vi.fn().mockRejectedValue(new Error('boom'));
	Object.defineProperty(orgs, 'orgs', { value: [] });
	const { wrapper } = await mountView(OrgsView, '/orgs');
	await wrapper.get('[data-testid=org-new]').trigger('click');
	await wrapper.find('[data-testid=org-name]').setValue('New one');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(wrapper.find('form').exists()).toBe(true);
	expect(
		wrapper
			.find('form')
			.element.parentElement?.querySelector('[role=alert]')
	).not.toBeNull();
});

test("wirecloud mode: the org list links to WireCloud's app, not its API", async () => {
	useSessionStore().instance = {
		authMode: 'wirecloud',
		wirecloudUrl: 'https://cloud.example.com',
		wirecloudAppUrl: 'https://app.cloud.example.com',
		registration: 'closed',
		mail: false,
	};
	const { wrapper } = await mountView(OrgsView, '/orgs');
	const link = wrapper.get('[data-testid=orgs-managed] a');
	expect(link.text()).toBe(en.wirecloud.open);
	expect(link.attributes('href')).toBe('https://app.cloud.example.com');
	expect(wrapper.find('[data-testid=org-new]').exists()).toBe(false);
});
