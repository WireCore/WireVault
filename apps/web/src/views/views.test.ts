import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import en from '../locales/en.json';
import de from '../locales/de.json';

const signUp = vi.fn<(body: unknown) => Promise<unknown>>();
const signIn = vi.fn<(body: unknown) => Promise<unknown>>();
vi.mock('../lib/authClient', () => ({
	authClient: {
		signUp: { email: (body: unknown) => signUp(body) },
		signIn: { email: (body: unknown) => signIn(body) },
		getSession: () => Promise.resolve({ data: null }),
	},
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: { lockAll: vi.fn() } }));

import RegisterView from './RegisterView.vue';
import SetupView from './SetupView.vue';
import LoginView from './LoginView.vue';

async function mountView(
	view: typeof RegisterView,
	url: string,
	locale = 'en'
) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', component: view },
			{ path: '/register', component: view },
			{ path: '/login', name: 'login', component: view },
		],
	});
	await router.push(url);
	const i18n = createI18n({
		legacy: false,
		locale,
		fallbackLocale: 'en',
		messages: { en, de },
	});
	return mount(view, { global: { plugins: [createPinia(), router, i18n] } });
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
