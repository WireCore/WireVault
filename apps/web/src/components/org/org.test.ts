import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { de, en } from '../../locales';

const org = vi.hoisted(() => ({
	listInvitations: vi.fn(),
	listAudit: vi.fn(),
	setPolicy: vi.fn(),
	listMembers: vi.fn(),
	createProvisioner: vi.fn(),
	getProvisioner: vi.fn(),
}));
const auth = vi.hoisted(() => ({
	organization: {
		inviteMember: vi.fn(),
		cancelInvitation: vi.fn(),
		updateMemberRole: vi.fn(),
		removeMember: vi.fn(),
		leave: vi.fn(),
		delete: vi.fn(),
	},
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
const reauthenticate = vi.hoisted(() => vi.fn());
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('@wirevault/client/lib/orgApi', () => org);
vi.mock('@wirevault/client/lib/serviceAccountApi', () => ({
	listServiceAccounts: vi.fn(),
}));
vi.mock('../../lib/authClient', () => ({ authClient: auth }));
vi.mock('../../lib/reauth', () => ({ reauthenticate }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: {
		lockAll: vi.fn(),
		fingerprint: vi.fn(
			async () => 'aaaa bbbb cccc dddd eeee ffff 0000 1111'
		),
	},
}));

import AuditList from './AuditList.vue';
import InvitationList from './InvitationList.vue';
import InviteDialog from './InviteDialog.vue';
import MemberList from './MemberList.vue';
import OrgSettings from './OrgSettings.vue';
import ProvisionerSettings from './ProvisionerSettings.vue';
import RecoveryNotice from './RecoveryNotice.vue';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore, type OrgInfo } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';

const pages = ['orgs'].map((name) => ({
	path: `/${name}`,
	name,
	component: { template: '<div />' },
}));

async function mountIt(component: object, props: object) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: pages,
	});
	await router.push('/orgs');
	const wrapper = mount(component, {
		props,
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

const ok = { data: {}, error: null };
const member = (over: object) => ({
	memberId: 'm',
	userId: 'u',
	name: 'N',
	email: 'n@x.y',
	role: 'member',
	joinedAt: '',
	key: { keyId: 1, publicKey: 'AAAA' },
	orgKeyGranted: false,
	...over,
});

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'me', email: 'me@x.y' };
	useItemsStore().load = vi.fn().mockResolvedValue(undefined);
});

// Member list

const members = [
	member({
		memberId: 'm1',
		userId: 'me',
		email: 'me@x.y',
		role: 'owner',
		orgKeyGranted: true,
	}),
	member({
		memberId: 'm2',
		userId: 'u2',
		email: 'ready@x.y',
		role: 'member',
	}),
	member({ memberId: 'm3', userId: 'u3', email: 'nokey@x.y', key: null }),
	member({ memberId: 'm4', userId: 'u4', email: 'adm@x.y', role: 'admin' }),
];

test('member list shows the three statuses and the fingerprint from the list', async () => {
	const { wrapper } = await mountIt(MemberList, {
		orgId: 'o1',
		role: 'owner',
		members,
		userId: 'me',
	});
	const status = (email: string) =>
		wrapper
			.find(`[data-testid="member-${email}"] [data-testid=member-status]`)
			.text();
	expect(status('ready@x.y')).toBe(en.orgs.member.ready);
	expect(status('nokey@x.y')).toBe(en.orgs.member.waitingKey);
	expect(status('adm@x.y')).toContain('waiting: approval by an admin');
	expect(wrapper.find('[data-testid=fingerprint]').text()).toContain(
		'aaaa bbbb'
	);
});

test('only owners and admins get role change and remove, never on themselves', async () => {
	const owner = await mountIt(MemberList, {
		orgId: 'o1',
		role: 'owner',
		members,
		userId: 'me',
	});
	expect(owner.wrapper.findAll('[data-testid=member-remove]')).toHaveLength(
		3
	);
	const plain = await mountIt(MemberList, {
		orgId: 'o1',
		role: 'member',
		members,
		userId: 'me',
	});
	expect(plain.wrapper.find('[data-testid=member-remove]').exists()).toBe(
		false
	);
	expect(plain.wrapper.find('[data-testid=member-role]').exists()).toBe(
		false
	);
	// An admin cannot touch an owner.
	const admin = await mountIt(MemberList, {
		orgId: 'o1',
		role: 'admin',
		members: [members[0], members[1]],
		userId: 'x',
	});
	expect(admin.wrapper.findAll('[data-testid=member-remove]')).toHaveLength(
		1
	);
});

test('changing a role calls the plugin and reports a change', async () => {
	auth.organization.updateMemberRole.mockResolvedValue(ok);
	const { wrapper } = await mountIt(MemberList, {
		orgId: 'o1',
		role: 'owner',
		members,
		userId: 'me',
	});
	const select = wrapper.find('[data-testid="member-ready@x.y"] select');
	await select.setValue('admin');
	await flushPromises();
	expect(auth.organization.updateMemberRole).toHaveBeenCalledWith({
		memberId: 'm2',
		role: 'admin',
		organizationId: 'o1',
	});
	expect(wrapper.emitted('changed')).toHaveLength(1);
});

test('O-LM on remove names the vaults', async () => {
	ui.confirm.mockResolvedValue(true);
	useItemsStore().vaults = [{ id: 'v1', name: 'Finance' }] as never;
	auth.organization.removeMember.mockResolvedValue({
		data: null,
		error: { code: 'O-LM', status: 409, vaultIds: ['v1', 'v9'] },
	});
	const { wrapper } = await mountIt(MemberList, {
		orgId: 'o1',
		role: 'owner',
		members,
		userId: 'me',
	});
	await wrapper
		.find('[data-testid="member-ready@x.y"] [data-testid=member-remove]')
		.trigger('click');
	await flushPromises();
	const text = wrapper.find('[data-testid=member-error]').text();
	expect(text).toContain('Finance');
	expect(text).toContain('v9');
});

test('O-LK on remove and on leave asks to let another admin receive the org key first', async () => {
	ui.confirm.mockResolvedValue(true);
	const refused = { data: null, error: { code: 'O-LK', status: 409 } };
	auth.organization.removeMember.mockResolvedValue(refused);
	auth.organization.leave.mockResolvedValue(refused);
	const list = await mountIt(MemberList, {
		orgId: 'o1',
		role: 'owner',
		members,
		userId: 'me',
	});
	await list.wrapper
		.find('[data-testid="member-adm@x.y"] [data-testid=member-remove]')
		.trigger('click');
	await flushPromises();
	expect(list.wrapper.find('[data-testid=member-error]').text()).toBe(
		en.errors['O-LK']
	);
	const settings = await mountIt(OrgSettings, { org: base() });
	await settings.wrapper.find('[data-testid=org-leave]').trigger('click');
	await flushPromises();
	expect(settings.wrapper.find('[data-testid=settings-error]').text()).toBe(
		en.errors['O-LK']
	);
});

test.each([
	['O-LK', en.errors['O-LK'], de.errors['O-LK']],
	['K-PR', en.errors['K-PR'], de.errors['K-PR']],
])(
	'%s on a role change shows its own text (German too)',
	async (code, english, german) => {
		auth.organization.updateMemberRole.mockResolvedValue({
			data: null,
			error: { code, status: code === 'K-PR' ? 403 : 409 },
		});
		const { wrapper } = await mountIt(MemberList, {
			orgId: 'o1',
			role: 'owner',
			members,
			userId: 'me',
		});
		await wrapper
			.find('[data-testid="member-adm@x.y"] select')
			.setValue('member');
		await flushPromises();
		expect(wrapper.find('[data-testid=member-error]').text()).toBe(english);
		expect(german).toBeTruthy();
		expect(german).not.toBe(english);
	}
);

// Invitations

const dialog = () => document.body.querySelector('[role=dialog]')!;

test('inviting asks for email and role in the dialog; without SMTP it says so, and the list shows the link with a copy button', async () => {
	org.listInvitations.mockResolvedValue([
		{
			id: 'i1',
			email: 'new@x.y',
			role: 'member',
			status: 'pending',
			expiresAt: '',
			link: 'https://v/invite/org/i1',
		},
	]);
	auth.organization.inviteMember.mockResolvedValue({
		data: { id: 'i1' },
		error: null,
	});
	const { wrapper: form } = await mountIt(InviteDialog, {
		orgId: 'o1',
		mail: false,
		open: true,
	});
	expect(dialog().textContent).toContain(en.orgs.inviteNoMail);
	const email = dialog().querySelector<HTMLInputElement>(
		'[data-testid=invite-email]'
	)!;
	email.value = 'new@x.y';
	email.dispatchEvent(new Event('input'));
	dialog().querySelector('form')!.dispatchEvent(new Event('submit'));
	await flushPromises();
	expect(auth.organization.inviteMember).toHaveBeenCalledWith({
		email: 'new@x.y',
		role: 'member',
		organizationId: 'o1',
	});
	expect(form.emitted('invited')).toHaveLength(1);
	form.unmount();
	const { wrapper } = await mountIt(InvitationList, {
		orgId: 'o1',
		mail: false,
	});
	expect(wrapper.text()).toContain('https://v/invite/org/i1');
});

test('with SMTP the list shows no link, and withdrawing works', async () => {
	org.listInvitations.mockResolvedValue([
		{
			id: 'i1',
			email: 'new@x.y',
			role: 'admin',
			status: 'pending',
			expiresAt: '',
			link: 'https://v/invite/org/i1',
		},
	]);
	auth.organization.cancelInvitation.mockResolvedValue(ok);
	const { wrapper } = await mountIt(InvitationList, {
		orgId: 'o1',
		mail: true,
	});
	expect(wrapper.text()).not.toContain('https://v/invite/org/i1');
	await wrapper.find('[data-testid=invitation-cancel]').trigger('click');
	await flushPromises();
	expect(auth.organization.cancelInvitation).toHaveBeenCalledWith({
		invitationId: 'i1',
	});
});

// Settings

const base = (over: Partial<OrgInfo> = {}) =>
	({
		id: 'o1',
		name: 'Org',
		slug: 'org',
		role: 'owner',
		policy: {
			adminsSeeAllVaults: true,
			recoveryEnabled: false,
			exportAllowed: true,
		},
		orgKey: {
			keyId: 1,
			publicKey: 'AAAA',
			stale: false,
			grant: { envelope: 'x' },
		},
		membership: { memberId: 'm1', key: null },
		pendingKeyRequests: 0,
		status: 'ready',
		...over,
	}) as OrgInfo;

test('the D36 switch needs a fresh session: A-RA asks for the password and retries', async () => {
	org.setPolicy
		.mockRejectedValueOnce(
			Object.assign(new Error('A-RA'), { code: 'A-RA' })
		)
		.mockResolvedValueOnce(undefined);
	reauthenticate.mockResolvedValue(true);
	const { wrapper } = await mountIt(OrgSettings, { org: base() });
	await wrapper.find('input[type=checkbox]').trigger('click');
	await flushPromises();
	expect(org.setPolicy).toHaveBeenCalledWith('o1', {
		adminsSeeAllVaults: false,
	});
	const form = wrapper.find('form[data-testid=reauth-form]');
	await form.find('input[type=password]').setValue('pw');
	await form.trigger('submit');
	await flushPromises();
	expect(reauthenticate).toHaveBeenCalledWith('me@x.y', 'pw');
	expect(org.setPolicy).toHaveBeenCalledTimes(2);
	expect(useItemsStore().load).toHaveBeenCalled();
});

test('O-LM on the switch names the vaults', async () => {
	useItemsStore().vaults = [{ id: 'v1', name: 'Finance' }] as never;
	org.setPolicy.mockRejectedValue(
		Object.assign(new Error('O-LM'), {
			code: 'O-LM',
			status: 409,
			body: { vaultIds: ['v1'] },
		})
	);
	const { wrapper } = await mountIt(OrgSettings, { org: base() });
	await wrapper.find('input[type=checkbox]').trigger('click');
	await flushPromises();
	expect(wrapper.find('[data-testid=settings-error]').text()).toContain(
		'Finance'
	);
});

test('settings show the org key fingerprint, the rotation hint and who may delete', async () => {
	useOrgsStore();
	const stale = base({
		orgKey: { keyId: 1, publicKey: 'AAAA', stale: true, grant: null },
	});
	const { wrapper } = await mountIt(OrgSettings, { org: stale });
	expect(wrapper.find('[data-testid=fingerprint]').text()).toContain(
		'aaaa bbbb'
	);
	expect(wrapper.text()).toContain(en.orgs.rotationRecommended);
	expect(wrapper.text()).toContain(en.orgs.notVerified);
	expect(wrapper.find('[data-testid=org-delete]').exists()).toBe(true);
	const admin = await mountIt(OrgSettings, { org: base({ role: 'admin' }) });
	expect(admin.wrapper.find('[data-testid=org-delete]').exists()).toBe(false);
	const plain = await mountIt(OrgSettings, { org: base({ role: 'member' }) });
	expect(plain.wrapper.find('[data-testid=policy-toggle]').exists()).toBe(
		false
	);
	expect(plain.wrapper.find('[data-testid=org-leave]').exists()).toBe(true);
	// Every role can compare the org key fingerprint.
	expect(plain.wrapper.find('[data-testid=fingerprint]').text()).toContain(
		'aaaa bbbb'
	);
	expect(plain.wrapper.text()).toContain(en.orgs.notVerified);
});

test('delete with O-VE says that the vaults must go first; leave goes back to the list', async () => {
	ui.confirm.mockResolvedValue(true);
	auth.organization.delete.mockResolvedValue({
		data: null,
		error: { code: 'O-VE', status: 409 },
	});
	auth.organization.leave.mockResolvedValue(ok);
	const { wrapper, router } = await mountIt(OrgSettings, { org: base() });
	await wrapper.find('[data-testid=org-delete]').trigger('click');
	await flushPromises();
	expect(wrapper.find('[data-testid=settings-error]').text()).toBe(
		en.errors['O-VE']
	);
	await wrapper.find('[data-testid=org-leave]').trigger('click');
	await flushPromises();
	expect(auth.organization.leave).toHaveBeenCalledWith({
		organizationId: 'o1',
	});
	expect(router.currentRoute.value.name).toBe('orgs');
});

// Audit log

const events = (from: number, n: number) =>
	Array.from({ length: n }, (_, i) => ({
		id: `e${from + i}`,
		action: 'member.join',
		actorUserId: 'u2',
		targetType: 'member',
		targetId: `t${from + i}`,
		data: null,
		ip: '10.0.0.1',
		userAgent: 'UA/1',
		createdAt: '2026-01-01T00:00:00Z',
	}));

test('audit log pages with before, translates actions and shows ip only in the details', async () => {
	org.listAudit
		.mockResolvedValueOnce(events(0, 50))
		.mockResolvedValueOnce(events(50, 3));
	const { wrapper } = await mountIt(AuditList, {
		orgId: 'o1',
		members: [member({ userId: 'u2', name: 'Eve' })],
	});
	expect(wrapper.findAll('[data-testid=audit-row]')).toHaveLength(50);
	expect(wrapper.text()).toContain('Member joined');
	expect(wrapper.text()).toContain('Eve');
	expect(wrapper.text()).not.toContain('10.0.0.1');
	expect(wrapper.text()).not.toContain('User agent');
	await wrapper.find('[data-testid=audit-details]').trigger('click');
	const detail = wrapper.find('[data-testid=audit-detail]').text();
	expect(detail).toContain('10.0.0.1');
	expect(detail).toContain(en.orgs.auditIp);
	expect(detail).toContain(en.orgs.auditUserAgent);
	await wrapper.find('[data-testid=audit-more]').trigger('click');
	await flushPromises();
	expect(org.listAudit).toHaveBeenLastCalledWith('o1', 'e49', 50);
	expect(wrapper.findAll('[data-testid=audit-row]')).toHaveLength(53);
	expect(wrapper.find('[data-testid=audit-more]').exists()).toBe(false);
});

// Recovery

test('the notice shows the org fingerprint and the state; the settings switch is disabled with D36 off and the D36 switch with recovery on', async () => {
	const on = base({
		policy: {
			adminsSeeAllVaults: true,
			recoveryEnabled: true,
			exportAllowed: true,
		},
		membership: {
			memberId: 'm1',
			key: {
				keyId: 1,
				publicKey: 'BBBB',
				privateWrap: 'w',
				recovery: { orgKeyId: 1 },
				stale: false,
			},
		},
	});
	const notice = await mountIt(RecoveryNotice, { org: on });
	expect(notice.wrapper.text()).toContain(en.orgs.recoveryNotice);
	expect(notice.wrapper.text()).toContain('aaaa bbbb');
	expect(notice.wrapper.text()).toContain(en.orgs.recoveryReady);
	const waiting = await mountIt(RecoveryNotice, {
		org: base({
			policy: {
				adminsSeeAllVaults: true,
				recoveryEnabled: true,
				exportAllowed: true,
			},
		}),
	});
	expect(waiting.wrapper.text()).toContain(en.orgs.recoverySettingUp);
	// A stale org key is being renewed, not set up.
	const renewing = await mountIt(RecoveryNotice, {
		org: { ...on, orgKey: { ...on.orgKey!, stale: true } },
	});
	expect(renewing.wrapper.text()).toContain(en.orgs.recoveryRenewing);
	expect(de.orgs.recoveryRenewing).toBe('wird erneuert');
	const off = await mountIt(RecoveryNotice, { org: base() });
	expect(off.wrapper.find('[data-testid=recovery-notice]').exists()).toBe(
		false
	);
	const noSeeAll = await mountIt(OrgSettings, {
		org: base({
			policy: {
				adminsSeeAllVaults: false,
				recoveryEnabled: false,
				exportAllowed: true,
			},
		}),
	});
	expect(
		noSeeAll.wrapper
			.find(
				'[data-testid=recovery-toggle] input, input[data-testid=recovery-toggle]'
			)
			.attributes('disabled')
	).toBeDefined();
	const withRec = await mountIt(OrgSettings, { org: on });
	expect(
		withRec.wrapper
			.find(
				'[data-testid=policy-toggle] input, input[data-testid=policy-toggle]'
			)
			.attributes('disabled')
	).toBeDefined();
});

test('switching recovery on asks for re-authentication on A-RA and retries', async () => {
	org.setPolicy
		.mockRejectedValueOnce(
			Object.assign(new Error('A-RA'), { code: 'A-RA' })
		)
		.mockResolvedValueOnce(undefined);
	reauthenticate.mockResolvedValue(true);
	const { wrapper } = await mountIt(OrgSettings, { org: base() });
	await wrapper
		.find(
			'[data-testid=recovery-toggle] input, input[data-testid=recovery-toggle]'
		)
		.trigger('click');
	await flushPromises();
	expect(org.setPolicy).toHaveBeenCalledWith('o1', {
		recoveryEnabled: true,
	});
	const form = wrapper.find('form[data-testid=reauth-form]');
	await form.find('input[type=password]').setValue('pw');
	await form.trigger('submit');
	await flushPromises();
	expect(org.setPolicy).toHaveBeenCalledTimes(2);
});

// Provisioner

test('without a provisioner the warning and the create button show', async () => {
	org.getProvisioner.mockResolvedValue(null);
	const { wrapper } = await mountIt(ProvisionerSettings, { orgId: 'o1' });
	expect(wrapper.text()).toContain(en.orgs.provisioner.hint);
	expect(de.orgs.provisioner.hint).toContain('technisch auf die Tresore');
	expect(wrapper.find('[data-testid=provisioner-create]').text()).toBe(
		en.orgs.provisioner.create
	);
});

test('closing the setup dialog asks first, unless the command was copied', async () => {
	org.getProvisioner.mockResolvedValueOnce(null).mockResolvedValue({
		memberId: 'p',
		setUp: false,
		membershipPublicKey: null,
		lastSeenAt: null,
	});
	org.createProvisioner.mockResolvedValue({
		memberId: 'p',
		setupToken: 'tok123',
	});
	const { wrapper } = await mountIt(ProvisionerSettings, { orgId: 'o1' });
	const open = async () => {
		await wrapper.find('[data-testid=provisioner-create]').trigger('click');
		await flushPromises();
	};
	const copyButton = async () => {
		document
			.querySelector(
				`button[aria-label="${en.orgs.provisioner.copyCommand}"]`
			)!
			.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		await flushPromises();
	};
	const done = async () => {
		[...document.querySelectorAll('[role=dialog] button')]
			.find((b) => b.textContent.trim() === en.orgs.provisioner.done)!
			.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		await flushPromises();
	};
	await open();
	// Not copied, "back": the dialog and the token stay.
	ui.confirm.mockResolvedValueOnce(false);
	await done();
	expect(ui.confirm).toHaveBeenCalledOnce();
	expect(ui.confirm.mock.calls[0][0]).toMatchObject({
		title: en.orgs.provisioner.closeTitle,
	});
	expect(document.body.textContent).toContain('tok123');
	// A refused clipboard write is no copy: it still asks.
	const writeText = vi.fn().mockRejectedValue(new Error('denied'));
	Object.defineProperty(navigator, 'clipboard', {
		value: { writeText },
		configurable: true,
	});
	ui.confirm.mockResolvedValueOnce(false);
	await copyButton();
	await done();
	expect(writeText).toHaveBeenCalledOnce();
	expect(ui.confirm).toHaveBeenCalledTimes(2);
	expect(document.body.textContent).toContain('tok123');
	// Copied: closes without a question.
	writeText.mockResolvedValue(undefined);
	await copyButton();
	await done();
	expect(ui.confirm).toHaveBeenCalledTimes(2);
	await vi.waitFor(() =>
		expect(document.querySelector('[role=dialog]')).toBeNull()
	);
	expect(document.body.textContent).not.toContain('tok123');
	wrapper.unmount();
});

test('creating shows the setup command once', async () => {
	org.getProvisioner.mockResolvedValueOnce(null).mockResolvedValueOnce({
		memberId: 'p',
		setUp: false,
		membershipPublicKey: null,
		lastSeenAt: null,
	});
	org.createProvisioner.mockResolvedValue({
		memberId: 'p',
		setupToken: 'tok123',
	});
	const { wrapper } = await mountIt(ProvisionerSettings, { orgId: 'o1' });
	await wrapper.find('[data-testid=provisioner-create]').trigger('click');
	await flushPromises();
	expect(org.createProvisioner).toHaveBeenCalledWith('o1');
	// In a dialog, which keeps it (in memory only) until it is closed.
	const dialog = document.querySelector('[role=dialog]')!;
	expect(
		dialog.querySelector('[data-testid=provisioner-command]')!.textContent
	).toBe(
		`wirevault provision init --server ${window.location.origin} --token tok123`
	);
	expect(dialog.textContent).toContain(en.orgs.provisioner.tokenHint);
	expect(wrapper.text()).toContain(en.orgs.provisioner.waiting);
	expect(wrapper.emitted('changed')).toHaveLength(1);
	expect(
		dialog.querySelector(
			`button[aria-label="${en.orgs.provisioner.copyCommand}"]`
		)
	).not.toBeNull();
	expect(
		JSON.stringify({ ...localStorage, ...sessionStorage })
	).not.toContain('tok123');
	ui.confirm.mockResolvedValueOnce(true);
	[...dialog.querySelectorAll('button')]
		.find((b) => b.textContent.trim() === en.orgs.provisioner.done)!
		.click();
	await flushPromises();
	expect(document.body.textContent).not.toContain('tok123');
	wrapper.unmount();
	// Once: a fresh panel (reload of the status) does not know the token.
	org.getProvisioner.mockResolvedValue({
		memberId: 'p',
		setUp: false,
		membershipPublicKey: null,
		lastSeenAt: null,
	});
	const again = await mountIt(ProvisionerSettings, { orgId: 'o1' });
	expect(again.wrapper.text()).not.toContain('tok123');
	expect(
		again.wrapper.find('[data-testid=provisioner-command]').exists()
	).toBe(false);
});

test('PV-EX on creating shows the existing provisioner and refreshes', async () => {
	org.getProvisioner.mockResolvedValueOnce(null).mockResolvedValueOnce({
		memberId: 'p',
		setUp: false,
		membershipPublicKey: null,
		lastSeenAt: null,
	});
	org.createProvisioner.mockRejectedValue(
		Object.assign(new Error('PV-EX'), { code: 'PV-EX' })
	);
	const { wrapper } = await mountIt(ProvisionerSettings, { orgId: 'o1' });
	await wrapper.find('[data-testid=provisioner-create]').trigger('click');
	await flushPromises();
	expect(wrapper.emitted('changed')).toHaveLength(1);
	expect(wrapper.find('[data-testid=provisioner-status]').exists()).toBe(
		true
	);
	// The refreshed status says it all: no PV-EX message beside it.
	expect(wrapper.find('[data-testid=provisioner-error]').exists()).toBe(
		false
	);
});

test('an expired setup token shows as expired, with the way out', async () => {
	org.getProvisioner.mockResolvedValue({
		memberId: 'p',
		setUp: false,
		setupExpired: true,
		membershipPublicKey: null,
		lastSeenAt: null,
	});
	const { wrapper } = await mountIt(ProvisionerSettings, { orgId: 'o1' });
	expect(wrapper.find('[data-testid=provisioner-status]').text()).toContain(
		en.orgs.provisioner.expired
	);
	expect(wrapper.text()).toContain(en.orgs.provisioner.expiredHint);
	expect(de.orgs.provisioner.expiredHint).toContain('neu an');
});

test('an existing provisioner shows status, fingerprint and last seen', async () => {
	org.getProvisioner.mockResolvedValue({
		memberId: 'p',
		setUp: true,
		membershipPublicKey: 'AAAA',
		lastSeenAt: '2026-12-10T10:00:00.000Z',
	});
	const { wrapper } = await mountIt(ProvisionerSettings, { orgId: 'o1' });
	expect(wrapper.find('[data-testid=provisioner-status]').text()).toContain(
		en.orgs.provisioner.setUp
	);
	expect(wrapper.find('[data-testid=fingerprint]').text()).toContain(
		'aaaa bbbb'
	);
	expect(wrapper.find('[data-testid=provisioner-seen]').text()).not.toContain(
		en.orgs.provisioner.never
	);
	expect(wrapper.find('[data-testid=provisioner-create]').exists()).toBe(
		false
	);
});

test('A-RA on creating asks for the password and repeats the call', async () => {
	org.getProvisioner.mockResolvedValue(null);
	org.createProvisioner
		.mockRejectedValueOnce(
			Object.assign(new Error('A-RA'), { code: 'A-RA' })
		)
		.mockResolvedValueOnce({ memberId: 'p', setupToken: 't' });
	reauthenticate.mockResolvedValue(true);
	const { wrapper } = await mountIt(ProvisionerSettings, { orgId: 'o1' });
	await wrapper.find('[data-testid=provisioner-create]').trigger('click');
	await flushPromises();
	const form = wrapper.find('form[data-testid=reauth-form]');
	await form.find('input[type=password]').setValue('pw');
	await form.trigger('submit');
	await flushPromises();
	expect(reauthenticate).toHaveBeenCalledWith('me@x.y', 'pw');
	expect(org.createProvisioner).toHaveBeenCalledTimes(2);
});

test('only owners and admins see the provisioner section in the settings', async () => {
	org.getProvisioner.mockResolvedValue(null);
	const admin = await mountIt(OrgSettings, { org: base({ role: 'admin' }) });
	expect(admin.wrapper.find('[data-testid=provisioner]').exists()).toBe(true);
	const plain = await mountIt(OrgSettings, { org: base({ role: 'member' }) });
	expect(plain.wrapper.find('[data-testid=provisioner]').exists()).toBe(
		false
	);
	expect(org.getProvisioner).toHaveBeenCalledTimes(1);
});

test('the provisioner has the service badge and no role select, but can be removed', async () => {
	const { wrapper } = await mountIt(MemberList, {
		orgId: 'o1',
		role: 'owner',
		userId: 'me',
		members: [
			...members,
			member({
				memberId: 'm9',
				userId: 'u9',
				email: 'svc@x.y',
				role: 'member',
				service: true,
			}),
		],
	});
	const row = wrapper.find('[data-testid="member-svc@x.y"]');
	expect(row.find('[data-testid=member-service]').text()).toBe(
		en.orgs.provisioner.badge
	);
	expect(row.find('[data-testid=member-role]').exists()).toBe(false);
	expect(row.find('[data-testid=member-remove]').exists()).toBe(true);
	expect(
		wrapper
			.find('[data-testid="member-ready@x.y"]')
			.find('[data-testid=member-service]')
			.exists()
	).toBe(false);
});
