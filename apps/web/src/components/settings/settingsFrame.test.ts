import { beforeEach, expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { de, en } from '../../locales';
import { useSessionStore } from '@wirevault/client/stores/session';
import SettingsFrame from './SettingsFrame.vue';

async function tabs() {
	const stub = { template: '<div />' };
	const router = createRouter({
		history: createMemoryHistory(),
		routes: ['settings', 'transfer', 'admin'].map((name) => ({
			path: `/${name}`,
			name,
			component: stub,
		})),
	});
	await router.push('/settings');
	const wrapper = mount(SettingsFrame, {
		props: { current: 'account' },
		global: {
			stubs: { AppFrame: { template: '<div><slot /></div>' } },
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
	return wrapper.text();
}

beforeEach(() => {
	setActivePinia(createPinia());
	useSessionStore().user = {
		id: 'u1',
		email: 'a@b.c',
		instanceRole: 'admin',
	};
});

test('the administration tab shows for an admin', async () => {
	expect(await tabs()).toContain(en.home.admin);
});

test('the administration tab is hidden in WireCloud mode', async () => {
	useSessionStore().instance = { authMode: 'wirecloud' } as never;
	expect(await tabs()).not.toContain(en.home.admin);
});
