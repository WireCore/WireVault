import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { de, en } from '../locales';

const signUp = vi.fn<(body: unknown) => Promise<unknown>>();
const signIn = vi.fn<(body: unknown) => Promise<unknown>>();
const sso = vi.fn<(body: unknown) => Promise<unknown>>();
vi.mock('../lib/authClient', () => ({
	authClient: {
		signUp: { email: (body: unknown) => signUp(body) },
		signIn: {
			email: (body: unknown) => signIn(body),
			sso: (body: unknown) => sso(body),
		},
		getSession: () => Promise.resolve({ data: null }),
	},
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn() },
}));

import RegisterView from './RegisterView.vue';
import SetupView from './SetupView.vue';
import LoginView from './LoginView.vue';
import {
	useSessionStore,
	type Instance,
} from '@wirevault/client/stores/session';

async function mountView(
	view: typeof RegisterView,
	url: string,
	locale = 'en',
	instance?: Instance
) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', component: view },
			{ path: '/register', component: view },
			{ path: '/login', name: 'login', component: view },
			{ path: '/connect-desktop', component: view },
		],
	});
	await router.push(url);
	const i18n = createI18n({
		legacy: false,
		locale,
		fallbackLocale: 'en',
		messages: { en, de },
	});
	const pinia = createPinia();
	setActivePinia(pinia);
	if (instance) useSessionStore().instance = instance;
	return mount(view, { global: { plugins: [pinia, router, i18n] } });
}

async function submit(wrapper: Awaited<ReturnType<typeof mountView>>) {
	await wrapper.find('input[type=email]').setValue('a@b.c');
	await wrapper
		.find('input[type=password]')
		.setValue('a-long-login-password');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
}

beforeEach(() => {
	signUp.mockReset();
	signIn.mockReset();
	sso.mockReset();
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				new Response(
					JSON.stringify({ registration: 'invite', mail: false })
				)
			)
		)
	);
});

test('RegisterView passes the invite token from the URL to sign-up', async () => {
	signUp.mockResolvedValue({ data: {}, error: null });
	const wrapper = await mountView(RegisterView, '/register?invite=tok123');
	await submit(wrapper);
	expect(signUp).toHaveBeenCalledWith(
		expect.objectContaining({ email: 'a@b.c', inviteToken: 'tok123' })
	);
});

test('RegisterView shows the server error for I-IV and I-EM in the current language', async () => {
	for (const code of ['I-IV', 'I-EM']) {
		// Project format {code, detail} and better-auth format {code, message}.
		signUp.mockResolvedValue({
			data: null,
			error: { code, message: 'raw', status: 403 },
		});
		const wrapper = await mountView(
			RegisterView,
			'/register?invite=x',
			'de'
		);
		await submit(wrapper);
		const text = wrapper.get('[role=alert]').text();
		expect(text).toBe(de.errors[code as 'I-IV' | 'I-EM']);
		expect(text).not.toBe(en.errors[code as 'I-IV' | 'I-EM']);
	}
	signUp.mockResolvedValue({
		data: null,
		error: { code: 'I-IV', detail: 'raw', status: 403 },
	});
	const wrapper = await mountView(RegisterView, '/register?invite=x');
	await submit(wrapper);
	expect(wrapper.get('[role=alert]').text()).toBe(en.errors['I-IV']);
});

test('SetupView explains login password vs master password', async () => {
	const wrapper = await mountView(SetupView, '/');
	expect(wrapper.text()).toContain(en.auth.loginPasswordNote);
	expect(en.auth.loginPasswordNote).toMatch(/login password/i);
	expect(en.auth.loginPasswordNote).toMatch(/master password/i);
});

test('LoginView shows the "email confirmed" note after the verification link, in en and de', async () => {
	for (const [locale, messages] of [
		['en', en],
		['de', de],
	] as const) {
		const wrapper = await mountView(LoginView, '/login?verified=1', locale);
		expect(wrapper.text()).toContain(messages.auth.verified);
	}
	const plain = await mountView(LoginView, '/login');
	expect(plain.text()).not.toContain(en.auth.verified);
	expect(en.auth.verified).not.toBe(de.auth.verified);
});

test('signing in with an unconfirmed address shows the translated EMAIL_NOT_VERIFIED message', async () => {
	signIn.mockResolvedValue({
		data: null,
		error: { code: 'EMAIL_NOT_VERIFIED', message: 'raw', status: 403 },
	});
	const wrapper = await mountView(LoginView, '/login', 'de');
	await submit(wrapper);
	expect(wrapper.get('[role=alert]').text()).toBe(
		de.errors.EMAIL_NOT_VERIFIED
	);
});

test('a sign-up that opens no session (SMTP) asks to confirm the mail', async () => {
	signUp.mockResolvedValue({ data: { token: null }, error: null });
	const wrapper = await mountView(RegisterView, '/register?invite=tok');
	await submit(wrapper);
	expect(wrapper.text()).toContain(en.auth.verifyMail);
});

const wirecloud: Instance = {
	authMode: 'wirecloud',
	wirecloudUrl: 'https://cloud.example.com',
	wirecloudAppUrl: 'https://app.cloud.example.com',
	registration: 'closed',
	mail: false,
	require2fa: false,
};

test('wirecloud mode: the login page has only the WireCloud button, which starts the sign-in there', async () => {
	sso.mockResolvedValue({ data: {}, error: null });
	const wrapper = await mountView(LoginView, '/login', 'en', wirecloud);
	expect(wrapper.find('input').exists()).toBe(false);
	const buttons = wrapper.findAll('button');
	expect(buttons.map((b) => b.text())).toEqual([en.wirecloud.signIn]);
	await buttons[0].trigger('click');
	await flushPromises();
	expect(sso).toHaveBeenCalledWith({
		providerId: 'wirecloud',
		callbackURL: '/',
		errorCallbackURL: '/login',
	});
	expect(signIn).not.toHaveBeenCalled();
});

test('wirecloud mode: a page restored from the bfcache is not busy any more', async () => {
	sso.mockResolvedValue({ data: {}, error: null });
	const wrapper = await mountView(LoginView, '/login', 'en', wirecloud);
	await wrapper.get('button').trigger('click');
	await flushPromises();
	const busy = () => wrapper.get('button').attributes('aria-busy') === 'true';
	expect(busy()).toBe(true);
	// A plain pageshow (first load) changes nothing.
	window.dispatchEvent(
		new PageTransitionEvent('pageshow', { persisted: false })
	);
	await flushPromises();
	expect(busy()).toBe(true);
	window.dispatchEvent(
		new PageTransitionEvent('pageshow', { persisted: true })
	);
	await flushPromises();
	expect(busy()).toBe(false);
	wrapper.unmount();
});

const back = '/connect-desktop?port=45123&state=s&challenge=c';

test('wirecloud mode: signing in comes back to the page in ?to=', async () => {
	sso.mockResolvedValue({ data: {}, error: null });
	const wrapper = await mountView(
		LoginView,
		`/login?to=${encodeURIComponent(back)}`,
		'en',
		wirecloud
	);
	await wrapper.get('button').trigger('click');
	await flushPromises();
	expect(sso).toHaveBeenCalledWith(
		expect.objectContaining({ callbackURL: back })
	);
});

test('local mode: signing in goes on to the page in ?to=', async () => {
	signIn.mockResolvedValue({ data: {}, error: null });
	const wrapper = await mountView(
		LoginView,
		`/login?to=${encodeURIComponent(back)}`
	);
	const session = useSessionStore();
	vi.spyOn(session, 'load').mockImplementation(async () => {
		session.user = { id: 'u', email: 'a@b.c' };
	});
	await submit(wrapper);
	expect(wrapper.vm.$route.fullPath).toBe(back);
});

test('wirecloud mode: the sign-in button is busy while the sign-in starts, a second click sends nothing', async () => {
	sso.mockReturnValue(new Promise(() => {}));
	const wrapper = await mountView(LoginView, '/login', 'en', wirecloud);
	const button = wrapper.get('button');
	await button.trigger('click');
	await button.trigger('click');
	await flushPromises();
	expect(sso).toHaveBeenCalledOnce();
	expect(button.attributes('aria-busy')).toBe('true');
});

test('wirecloud mode: a refusal reason from WireCloud is shown in words, an unknown one generically', async () => {
	const no = await mountView(
		LoginView,
		'/login?wc_error=no_grant',
		'de',
		wirecloud
	);
	expect(no.get('[role=alert]').text()).toContain(
		de.wirecloud.errors.no_grant
	);
	for (const reason of Object.keys(en.wirecloud.errors)) {
		const w = await mountView(
			LoginView,
			`/login?wc_error=${reason}`,
			'en',
			wirecloud
		);
		expect(w.get('[role=alert]').text()).toContain(
			en.wirecloud.errors[reason as keyof typeof en.wirecloud.errors]
		);
	}
	for (const url of [
		'/login?wc_error=whatever',
		'/login?error=invalid_state',
	]) {
		const w = await mountView(LoginView, url, 'en', wirecloud);
		expect(w.get('[role=alert]').text()).toBe(en.wirecloud.failed);
	}
	expect(Object.keys(en.wirecloud.errors).sort()).toEqual(
		[
			'no_grant',
			'mfa_required',
			'account_suspended',
			'subscription_required',
			'app_not_available',
			'unknown_audience',
			'email_conflict',
			'unknown_role',
			'invalid_contract',
		].sort()
	);
	expect(Object.keys(de.wirecloud.errors).sort()).toEqual(
		Object.keys(en.wirecloud.errors).sort()
	);
});

test('local mode: the login page has no WireCloud button and ignores wc_error', async () => {
	const wrapper = await mountView(LoginView, '/login?wc_error=no_grant');
	expect(wrapper.find('input[type=email]').exists()).toBe(true);
	expect(wrapper.text()).not.toContain(en.wirecloud.signIn);
	expect(wrapper.text()).not.toContain(en.wirecloud.errors.no_grant);
});

test('RegisterView without an invitation shows the "invitation no longer valid" screen of the board', async () => {
	const wrapper = await mountView(RegisterView, '/register', 'de');
	expect(wrapper.get('h1').text()).toBe(de.auth.inviteInvalidTitle);
	expect(wrapper.get('[data-testid=invite-invalid]').text()).toContain(
		de.auth.inviteInvalidBody
	);
	expect(wrapper.find('form').exists()).toBe(false);
	// The way out is a link, not a button.
	expect(
		wrapper.get('[data-testid=invite-invalid] a').attributes('href')
	).toBe('/login');
});

test('LoginView: the second step takes over the heading, the backup code its own', async () => {
	signIn.mockResolvedValue({
		data: { twoFactorRedirect: true },
		error: null,
	});
	const wrapper = await mountView(LoginView, '/login', 'de');
	expect(wrapper.get('h1').text()).toBe(de.auth.loginTitle);
	await submit(wrapper);
	await flushPromises();
	expect(wrapper.get('h1').text()).toBe(de.twoFactor.stepTitle);
	const toggle = wrapper
		.findAll('button')
		.find((b) => b.text() === de.twoFactor.useBackup)!;
	await toggle.trigger('click');
	expect(wrapper.get('h1').text()).toBe(de.twoFactor.backupTitle);
	expect(wrapper.text()).toContain(de.twoFactor.notRecoveryTitle);
});

test('AuthForm keeps the second-step heading when the page does not take it over (org invite)', async () => {
	signIn.mockResolvedValue({
		data: { twoFactorRedirect: true },
		error: null,
	});
	const { default: AuthForm } = await import('../components/AuthForm.vue');
	const { h } = await import('vue');
	const wrapper = await mountView(
		{ render: () => h(AuthForm, { kind: 'login' }) } as never,
		'/login',
		'de'
	);
	await submit(wrapper);
	expect(wrapper.get('h2').text()).toBe(de.twoFactor.stepTitle);
	expect(wrapper.text()).toContain(de.twoFactor.stepSubtitle);
});
