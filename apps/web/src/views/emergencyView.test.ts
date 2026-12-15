import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { en } from '../locales';

const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
const host = vi.hoisted((): { kind: 'web' | 'desktop' } => ({ kind: 'web' }));
vi.mock('../host', async (original) => ({
	...(await original<object>()),
	useAppHost: () => ({ kind: host.kind, openWebApp: vi.fn() }),
}));
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('../lib/reauth', () => ({ reauthenticate: vi.fn() }));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { fingerprint: vi.fn(async () => 'aaaa bbbb') },
}));
const recovery = vi.hoisted(() => ({
	recoveryOrgs: vi.fn(),
	requestRecovery: vi.fn(),
}));
vi.mock('@wirevault/client/lib/recoveryApi', () => recovery);
vi.mock('@wirevault/client/lib/keysApi', async (original) => ({
	...(await original<object>()),
	getMyKeys: vi.fn(async () => ({ keyId: 1 })),
}));

import EmergencyView from './EmergencyView.vue';
import EmergencyVaultView from './EmergencyVaultView.vue';
import MembershipRecovery from '../components/org/MembershipRecovery.vue';
import Sidebar from '../components/vault/Sidebar.vue';
import type {
	OwnedContactDto,
	TrustedContactDto,
} from '@wirevault/client/lib/emergencyApi';
import { useEmergencyStore } from '@wirevault/client/stores/emergency';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';

const apiError = (code: string, status: number) =>
	Object.assign(new Error(code), { code, status });
const base = {
	waitDays: 7,
	createdAt: '2026-12-01T00:00:00Z',
	acceptedAt: null,
	readyAt: null,
	requestedAt: null,
	waitEndsAt: null,
	rejectedAt: null,
	grantedAt: null,
	revokedAt: null,
};
const contact = (over: Partial<OwnedContactDto> = {}): OwnedContactDto => ({
	...base,
	id: 'c1',
	kind: 'view',
	state: 'requested',
	waitEndsAt: new Date(Date.now() + 2.5 * 86_400_000).toISOString(),
	email: 'bo@x.y',
	grantee: {
		userId: 'u2',
		name: 'Bo',
		email: 'bo@x.y',
		key: { keyId: 1, publicKey: 'AAAA' },
	},
	stale: false,
	...over,
});
const trusted = (over: Partial<TrustedContactDto> = {}): TrustedContactDto => ({
	...base,
	id: 't1',
	kind: 'takeover',
	state: 'granted',
	owner: {
		userId: 'u3',
		name: 'Ann',
		email: 'ann@x.y',
		key: { keyId: 1, publicKey: 'AAAA' },
	},
	account: { keyId: 1, envelope: 'e' },
	...over,
});

// The router of the last mount.
let router: ReturnType<typeof createRouter>;
function mountView(component: unknown = EmergencyView, props = {}) {
	router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: { template: '<p />' } },
			{ path: '/e', name: 'emergency', component: { template: '<p />' } },
			{
				path: '/e/:contactId',
				name: 'emergency-vault',
				component: { template: '<p />' },
			},
			{ path: '/h', name: 'health', component: { template: '<p />' } },
			{ path: '/t', name: 'transfer', component: { template: '<p />' } },
			{ path: '/s', name: 'sends', component: { template: '<p />' } },
			{ path: '/o', name: 'orgs', component: { template: '<p />' } },
			{ path: '/x', name: 'settings', component: { template: '<p />' } },
		],
	});
	return mount(component as typeof EmergencyView, {
		props,
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
			stubs: {
				ReauthPrompt: { template: '<div data-testid="reauth" />' },
			},
		},
	});
}

let emergency: ReturnType<typeof useEmergencyStore>;
beforeEach(() => {
	vi.resetAllMocks();
	host.kind = 'web';
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	useItemsStore().vaults = [
		{
			id: 'v1',
			name: 'Mine',
			role: 'manage',
			revision: 1,
			keyVersion: 1,
			orgId: null,
			keyStale: false,
			exposedAt: null,
			rotating: null,
		},
	];
	emergency = useEmergencyStore();
	vi.spyOn(emergency, 'refresh').mockImplementation(async () => {
		emergency.loaded = true;
	});
});

test('an invitation says it went out if an account exists; without mail on the server the page and the refusal say so', async () => {
	const invite = vi.spyOn(emergency, 'invite').mockResolvedValue();
	const w = mountView();
	await flushPromises();
	await w.get('[data-testid=emergency-email]').setValue('bo@x.y');
	await w.get('[data-testid=emergency-wait]').setValue('3');
	await w.get('[data-testid=emergency-invite]').trigger('submit');
	await flushPromises();
	expect(invite).toHaveBeenCalledWith('bo@x.y', 'view', 3);
	expect(w.get('[data-testid=emergency-info]').text()).toBe(
		en.emergency.invited
	);

	useSessionStore().instance = { mail: false } as never;
	invite.mockRejectedValue(apiError('EM-MAIL', 409));
	await w.get('[data-testid=emergency-email]').setValue('bo@x.y');
	await w.get('[data-testid=emergency-invite]').trigger('submit');
	await flushPromises();
	expect(w.get('[data-testid=emergency-error]').text()).toBe(
		en.errors['EM-MAIL']
	);
	expect(w.get('[data-testid=emergency-no-mail]').text()).toBe(
		en.emergency.noMail
	);
});

test('the takeover kind warns, and names the orgs only the user holds the org key of', async () => {
	vi.spyOn(emergency, 'soleKeyOrgs').mockResolvedValue(['Acme']);
	const w = mountView();
	await flushPromises();
	expect(w.find('[data-testid=emergency-takeover-warning]').exists()).toBe(
		false
	);
	await w.get('select[data-testid=emergency-kind]').setValue('takeover');
	await flushPromises();
	expect(w.get('[data-testid=emergency-takeover-warning]').text()).toBe(
		en.emergency.takeoverWarning
	);
	expect(w.get('[data-testid=emergency-sole-orgs]').text()).toBe(
		en.emergency.soleKeyOrgs.replace('{orgs}', 'Acme')
	);
});

test('a request shows the wait left; reject at once, approve early and end only after confirming', async () => {
	emergency.contacts = [contact()];
	const reject = vi.spyOn(emergency, 'reject').mockResolvedValue();
	const approve = vi.spyOn(emergency, 'approve').mockResolvedValue();
	const end = vi.spyOn(emergency, 'end').mockResolvedValue();
	const w = mountView();
	await flushPromises();
	const row = w.get('[data-testid="contact-bo@x.y"]');
	expect(row.get('[data-testid=contact-state]').text()).toBe(
		'access requested'
	);
	expect(row.text()).toContain('3 days left');
	await row.get('[data-testid=contact-reject]').trigger('click');
	await flushPromises();
	expect(reject).toHaveBeenCalledWith('c1');

	ui.confirm.mockResolvedValueOnce(false);
	await row.get('[data-testid=contact-approve]').trigger('click');
	await flushPromises();
	expect(approve).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(true);
	await row.get('[data-testid=contact-approve]').trigger('click');
	await flushPromises();
	expect(approve).toHaveBeenCalledWith('c1');

	ui.confirm.mockResolvedValueOnce(true);
	await row.get('[data-testid=contact-revoke]').trigger('click');
	await flushPromises();
	expect(end).toHaveBeenCalledWith('c1');
});

test('wraps that are due and a failed upload are shown to the owner', async () => {
	emergency.contacts = [contact({ state: 'ready', stale: true })];
	emergency.wrapError = new Error('EMERGENCY_VAULT_LOCKED');
	const w = mountView();
	await flushPromises();
	expect(w.find('[data-testid=contact-due]').exists()).toBe(true);
	expect(w.get('[data-testid=emergency-wrap-error]').text()).toContain(
		en.errors.EMERGENCY_VAULT_LOCKED
	);
});

test('for others: accept an invitation, request after it is ready, and see the wait left', async () => {
	emergency.trusted = [
		trusted({ id: 'a', kind: 'view', state: 'invited', account: null }),
	];
	const accept = vi.spyOn(emergency, 'accept').mockResolvedValue();
	const w = mountView();
	await flushPromises();
	await w.get('[data-testid=trusted-accept]').trigger('click');
	await flushPromises();
	expect(accept).toHaveBeenCalledWith('a');

	emergency.trusted = [
		trusted({ id: 'a', kind: 'view', state: 'ready', account: null }),
	];
	const request = vi.spyOn(emergency, 'request').mockResolvedValue();
	await flushPromises();
	await w.get('[data-testid=trusted-request]').trigger('click');
	await flushPromises();
	expect(request).toHaveBeenCalledWith('a');

	emergency.trusted = [
		trusted({
			id: 'a',
			kind: 'view',
			state: 'requested',
			account: null,
			waitEndsAt: new Date(Date.now() + 86_400_000).toISOString(),
		}),
	];
	await flushPromises();
	expect(w.get('[data-testid=trusted-remaining]').text()).toBe(
		'(1 day left)'
	);
	expect(w.find('[data-testid=trusted-request]').exists()).toBe(false);
});

test('a granted takeover asks to confirm, sets the new master password, asks for the login password on A-RA and then explains what follows', async () => {
	emergency.trusted = [trusted()];
	const takeover = vi
		.spyOn(emergency, 'takeover')
		.mockRejectedValueOnce(apiError('A-RA', 403))
		.mockResolvedValue();
	ui.confirm.mockResolvedValue(true);
	const w = mountView();
	await flushPromises();
	const form = w.get('[data-testid=takeover-form]');
	const [password, repeat] = form.findAll('input');
	await password.setValue('New-Pw!x7Qz9Lm2Xv');
	await repeat.setValue('different');
	await form.trigger('submit');
	await flushPromises();
	expect(takeover).not.toHaveBeenCalled();
	expect(w.get('[data-testid=emergency-error]').text()).toBe(
		en.vault.mismatch
	);

	await repeat.setValue('New-Pw!x7Qz9Lm2Xv');
	await form.trigger('submit');
	await flushPromises();
	expect(takeover).toHaveBeenCalledWith('t1', 'New-Pw!x7Qz9Lm2Xv');
	expect(w.find('[data-testid=reauth]').exists()).toBe(true);
	expect(w.find('[data-testid=emergency-takeover-done]').exists()).toBe(
		false
	);
});

test('a corrupted new password wrap is reported and nothing claims success', async () => {
	emergency.trusted = [trusted()];
	vi.spyOn(emergency, 'takeover').mockRejectedValue(
		new Error('TAKEOVER_VERIFY')
	);
	ui.confirm.mockResolvedValue(true);
	const w = mountView();
	await flushPromises();
	const form = w.get('[data-testid=takeover-form]');
	for (const input of form.findAll('input'))
		await input.setValue('New-Pw!x7Qz9Lm2Xv');
	await form.trigger('submit');
	await flushPromises();
	expect(w.get('[data-testid=emergency-error]').text()).toBe(
		en.errors.TAKEOVER_VERIFY
	);
	expect(w.find('[data-testid=emergency-takeover-done]').exists()).toBe(
		false
	);
});

test('after a takeover the page says the orgs need their recovery and the login password stays', async () => {
	emergency.trusted = [trusted()];
	vi.spyOn(emergency, 'takeover').mockResolvedValue();
	ui.confirm.mockResolvedValue(true);
	const w = mountView();
	await flushPromises();
	const form = w.get('[data-testid=takeover-form]');
	for (const input of form.findAll('input'))
		await input.setValue('New-Pw!x7Qz9Lm2Xv');
	await form.trigger('submit');
	await flushPromises();
	const done = w.get('[data-testid=emergency-takeover-done]').text();
	expect(done).toBe(en.emergency.takeoverDone.replace('{name}', 'Ann'));
	expect(done).toContain('login password');
	expect(done).toContain('account recovery');
});

test('the desktop app leaves the takeover to the web app', async () => {
	host.kind = 'desktop';
	emergency.trusted = [trusted()];
	const w = mountView();
	await flushPromises();
	expect(w.find('[data-testid=takeover-form]').exists()).toBe(false);
	expect(w.get('[data-testid=open-web-app]').text()).toBe(
		en.emergency.takeoverDesktop
	);
});

test('the sidebar shows vaults of emergency access in their own area, never among the private vaults', async () => {
	emergency.vaults = [
		{ id: 'ev', name: 'Their vault', contactId: 't1', ownerName: 'Ann' },
	];
	const w = mountView(Sidebar, {
		filter: { kind: 'all' },
		folders: [],
		tags: [],
		customTypes: [],
		admin: false,
		vaults: useItemsStore().vaults,
		orgs: [],
	});
	await flushPromises();
	expect(w.get('[data-testid=group-private]').text()).not.toContain(
		'Their vault'
	);
	const area = w.get('[data-testid=emergency-group-t1]');
	expect(area.text()).toContain('Emergency access: Ann');
	expect(area.get('a').attributes('href')).toBe('/e/t1?vault=ev');
});

test("the read view shows the owner's items with their fields and offers no change at all", async () => {
	emergency.vaults = [
		{ id: 'ev', name: 'Their vault', contactId: 't1', ownerName: 'Ann' },
	];
	emergency.items = new Map([
		[
			'i1',
			{
				id: 'i1',
				vaultId: 'ev',
				revision: 1,
				item: {
					type: 'note',
					templateVersion: 1,
					title: 'Their note',
					sections: [],
				} as never,
				deletedAt: null,
				updatedAt: '2026-12-01T00:00:00Z',
			},
		],
	]);
	const w = mountView(EmergencyVaultView);
	await router.push('/e/t1');
	await flushPromises();
	expect(w.text()).toContain('Emergency access: Ann');
	expect(w.find('[data-testid=emergency-read-only]').exists()).toBe(true);
	await w.get('[data-testid=emergency-item]').trigger('click');
	await flushPromises();
	expect(w.get('[data-testid=item-detail]').text()).toContain('Their note');
	for (const id of ['edit', 'trash', 'item-share', 'history', 'new-item'])
		expect(w.find(`[data-testid=${id}]`).exists()).toBe(false);
	// No attachments upload either.
	expect(w.find('input[type=file]').exists()).toBe(false);
});

test('an org whose membership wrap was dropped offers the org recovery to the active key', async () => {
	const orgs = useOrgsStore();
	vi.spyOn(orgs, 'recoveryNeeded', 'get').mockReturnValue(['o1', 'o2']);
	vi.spyOn(orgs, 'orgs', 'get').mockReturnValue([
		{ id: 'o1', name: 'Acme' },
		{ id: 'o2', name: 'Solo' },
	] as never);
	recovery.recoveryOrgs.mockResolvedValue([
		{
			orgId: 'o1',
			name: 'Acme',
			orgKey: { keyId: 1, publicKey: 'AAAA' },
			request: null,
		},
	]);
	recovery.requestRecovery.mockResolvedValue({ id: 'r' });
	const w = mountView(MembershipRecovery);
	await flushPromises();
	const rows = w.findAll('[data-testid=org-recovery-org]');
	expect(rows[1].text()).toContain(en.orgs.recoveryNoHelp);
	await rows[0].get('[data-testid=org-recovery-ask]').trigger('click');
	await flushPromises();
	expect(recovery.requestRecovery).toHaveBeenCalledWith('o1', 1);
});
