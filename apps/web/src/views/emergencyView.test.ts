import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { ref } from 'vue';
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
import AppSidebar from '../components/layout/AppSidebar.vue';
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
	ownerPin: 'pin',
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
				// The frame needs the app's stores; the page is under test.
				AppFrame: { template: '<div><slot /></div>' },
				ReauthPrompt: { template: '<div data-testid="reauth" />' },
			},
		},
	});
}

// The takeover screen of a granted takeover contact; `n`: which one.
async function openTakeover(w: ReturnType<typeof mountView>, n = 0) {
	await w.findAll('[data-testid=trusted-takeover]').at(n)!.trigger('click');
	await flushPromises();
	return w.get('[data-testid=takeover-form]');
}
// "I understand" on that screen.
const understand = (w: ReturnType<typeof mountView>) =>
	w.get('[data-testid=takeover-understood]').trigger('click');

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
			folders: [],
			foldersUnreadable: false,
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
	vi.spyOn(emergency, 'soleKeyOrgs').mockResolvedValue({
		sole: ['Acme'],
		unchecked: [],
	});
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
	// The banner at the top has the two answers to a request.
	const banner = w.get('[data-testid="contact-request-bo@x.y"]');
	await banner.get('[data-testid=contact-reject]').trigger('click');
	await flushPromises();
	expect(reject).toHaveBeenCalledWith('c1');

	ui.confirm.mockResolvedValueOnce(false);
	await banner.get('[data-testid=contact-approve]').trigger('click');
	await flushPromises();
	expect(approve).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(true);
	await banner.get('[data-testid=contact-approve]').trigger('click');
	await flushPromises();
	expect(approve).toHaveBeenCalledWith('c1');

	ui.confirm.mockResolvedValueOnce(true);
	await row.get('[data-testid=contact-more]').trigger('click');
	await flushPromises();
	[...document.body.querySelectorAll<HTMLElement>('[role=menuitem]')]
		.find((e) => e.textContent?.includes(en.emergency.revoke))!
		.click();
	await flushPromises();
	expect(end).toHaveBeenCalledWith('c1');
});

test('wraps that are due and a failed upload are shown to the owner', async () => {
	emergency.contacts = [contact({ state: 'ready', stale: true })];
	emergency.pinned = new Set(['c1']);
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
	const form = await openTakeover(w);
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
	await understand(w);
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
	const form = await openTakeover(w);
	for (const input of form.findAll('input[type=password]'))
		await input.setValue('New-Pw!x7Qz9Lm2Xv');
	await understand(w);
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
	const form = await openTakeover(w);
	for (const input of form.findAll('input[type=password]'))
		await input.setValue('New-Pw!x7Qz9Lm2Xv');
	await understand(w);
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
	expect(w.find('[data-testid=trusted-takeover]').exists()).toBe(false);
	expect(w.find('[data-testid=takeover-form]').exists()).toBe(false);
	expect(w.get('[data-testid=open-web-app]').text()).toBe(
		en.emergency.takeoverDesktop
	);
});

test('the sidebar shows vaults of emergency access in their own area, never among the private vaults', async () => {
	emergency.vaults = [
		{ id: 'ev', name: 'Their vault', contactId: 't1', ownerName: 'Ann' },
	];
	const w = mountView(AppSidebar);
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
	for (const id of ['edit', 'trash', 'item-share', 'history'])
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

test('the sole-holder check follows orgs that load late and names orgs it could not check', async () => {
	const sole = vi
		.spyOn(emergency, 'soleKeyOrgs')
		.mockResolvedValueOnce({ sole: [], unchecked: [] })
		.mockResolvedValue({ sole: ['Acme'], unchecked: ['Down'] });
	// The org list arrives after the choice (a page opened from a mail).
	const late = ref<{ id: string; name: string }[]>([]);
	vi.spyOn(useOrgsStore(), 'orgs', 'get').mockImplementation(
		() => late.value as never
	);
	const w = mountView();
	await flushPromises();
	await w.get('select[data-testid=emergency-kind]').setValue('takeover');
	await flushPromises();
	expect(w.find('[data-testid=emergency-sole-orgs]').exists()).toBe(false);
	late.value = [{ id: 'o1', name: 'Acme' }];
	await flushPromises();
	expect(sole).toHaveBeenCalledTimes(2);
	expect(w.get('[data-testid=emergency-sole-orgs]').text()).toContain('Acme');
	expect(w.get('[data-testid=emergency-sole-unchecked]').text()).toBe(
		en.emergency.soleUnchecked.replace('{orgs}', 'Down')
	);
});

test('a key not confirmed yet asks for the fingerprint; a changed key warns; confirming pins the listed key', async () => {
	emergency.contacts = [
		contact({ state: 'accepted', ownerPin: null }),
		contact({
			id: 'c2',
			email: 'cy@x.y',
			state: 'ready',
			grantee: {
				userId: 'u3',
				name: 'Cy',
				email: 'cy@x.y',
				key: { keyId: 2, publicKey: 'BBBB' },
			},
		}),
	];
	emergency.needsConfirm = new Map([
		['c1', 'new'],
		['c2', 'changed'],
	]);
	const confirmKey = vi.spyOn(emergency, 'confirmKey').mockResolvedValue();
	const w = mountView();
	await flushPromises();
	const first = w.get('[data-testid="contact-bo@x.y"]');
	expect(first.find('[data-testid=contact-key-changed]').exists()).toBe(
		false
	);
	expect(first.find('[data-testid=contact-due]').exists()).toBe(false);
	const second = w.get('[data-testid="contact-cy@x.y"]');
	expect(second.get('[data-testid=contact-key-changed]').text()).toBe(
		en.emergency.keyChanged.replaceAll('{name}', 'Cy')
	);

	ui.confirm.mockResolvedValueOnce(false);
	await first.get('[data-testid=contact-confirm-key]').trigger('click');
	await flushPromises();
	expect(confirmKey).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(true);
	await second.get('[data-testid=contact-confirm-key]').trigger('click');
	await flushPromises();
	expect(ui.confirm).toHaveBeenLastCalledWith(
		expect.objectContaining({
			description: en.emergency.confirmKeyBody.replace('{name}', 'Cy'),
		})
	);
	expect(confirmKey).toHaveBeenCalledWith('c2', {
		keyId: 2,
		publicKey: 'BBBB',
	});
});

test('approving a takeover early says what it allows', async () => {
	emergency.contacts = [contact({ kind: 'takeover' })];
	vi.spyOn(emergency, 'approve').mockResolvedValue();
	ui.confirm.mockResolvedValue(false);
	const w = mountView();
	await flushPromises();
	await w.get('[data-testid=contact-approve]').trigger('click');
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledWith(
		expect.objectContaining({
			description: en.emergency.approveTakeover.replace('{name}', 'Bo'),
		})
	);
});

test('for others: a hint while the owner has not sent keys, a notice when the keys no longer fit, and one form per takeover', async () => {
	emergency.trusted = [
		trusted({ id: 'a', kind: 'view', state: 'accepted', account: null }),
		trusted({ id: 'b', kind: 'view', account: null }),
		trusted({ id: 't1' }),
		trusted({
			id: 't2',
			owner: { userId: 'u9', name: 'Zoe', email: 'zoe@x.y', key: null },
		}),
	];
	emergency.outdated = new Set(['b']);
	const w = mountView();
	await flushPromises();
	expect(w.get('[data-testid=trusted-waiting]').text()).toBe(
		en.emergency.waitingForOwner.replace('{name}', 'Ann')
	);
	expect(w.get('[data-testid=trusted-outdated]').text()).toBe(
		en.emergency.keysOutdated.replace('{name}', 'Ann')
	);
	// One screen per takeover: what is typed for one is not in the other.
	const [first, second] = w.findAll('[data-testid=trusted-takeover]');
	expect(second).toBeDefined();
	const form = await openTakeover(w, 0);
	await form.findAll('input')[0].setValue('only here');
	await w.get('[data-testid=takeover-cancel]').trigger('click');
	await flushPromises();
	expect(first.exists()).toBe(true);
	const other = await openTakeover(w, 1);
	expect((other.findAll('input')[0].element as HTMLInputElement).value).toBe(
		''
	);
});

test('the takeover button stays off until "I understand" is ticked', async () => {
	emergency.trusted = [trusted()];
	const w = mountView();
	await flushPromises();
	await openTakeover(w);
	const submit = () => w.get('[data-testid=takeover-submit]');
	expect(submit().attributes('disabled')).toBeDefined();
	await understand(w);
	await flushPromises();
	expect(submit().attributes('disabled')).toBeUndefined();
});
