import { watch } from 'vue';
import {
	createRouter,
	createWebHashHistory,
	type RouterHistory,
} from 'vue-router';
import { apiFetch } from '@wirevault/client/lib/http';
import {
	useSessionStore,
	type Instance,
} from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { session } from './session';

const vaultView = () => import('@web/views/VaultView.vue');

/// The web app's pages that work with the app's own (bearer) session, plus
/// the app's settings. Account pages, admin and anything signed out stay in
/// the web app (`AppHost.openWebApp`). Hash history: a reload of the
/// WebView keeps the page.
export function createDesktopRouter(
	history: RouterHistory = createWebHashHistory()
) {
	const router = createRouter({
		history,
		routes: [
			{
				path: '/unlock',
				name: 'unlock',
				component: () => import('@web/views/UnlockView.vue'),
			},
			{ path: '/', name: 'home', component: vaultView },
			{ path: '/items/:id', name: 'item', component: vaultView },
			{
				path: '/health',
				name: 'health',
				component: () => import('@web/views/HealthView.vue'),
			},
			{
				path: '/generator',
				name: 'generator',
				component: () => import('@web/views/GeneratorView.vue'),
			},
			{
				path: '/duplicates',
				name: 'duplicates',
				component: () => import('@web/views/DuplicatesView.vue'),
			},
			{
				path: '/transfer',
				name: 'transfer',
				component: () => import('@web/views/TransferView.vue'),
			},
			{
				path: '/sends',
				name: 'sends',
				component: () => import('@web/views/SendsView.vue'),
			},
			{
				path: '/emergency',
				name: 'emergency',
				component: () => import('@web/views/EmergencyView.vue'),
			},
			{
				path: '/emergency/:contactId',
				name: 'emergency-vault',
				component: () => import('@web/views/EmergencyVaultView.vue'),
			},
			{
				path: '/orgs',
				name: 'orgs',
				component: () => import('@web/views/OrgsView.vue'),
			},
			{
				path: '/orgs/:orgId',
				name: 'org',
				component: () => import('@web/views/OrgView.vue'),
			},
			{
				path: '/settings',
				name: 'settings',
				component: () => import('./views/SettingsView.vue'),
			},
			{ path: '/:rest(.*)*', redirect: '/' },
		],
	});

	// While not connected the app shows the connect page over any route.
	router.beforeEach((to) => {
		const unlocked = useVaultStore().status === 'unlocked';
		if (!unlocked) return to.name === 'unlock' || { name: 'unlock' };
		return to.name !== 'unlock' || { name: 'home' };
	});

	// Locking (button, tray, idle, expired session) leaves the current page.
	watch(
		() => useVaultStore().status,
		(status) => {
			if (status !== 'unlocked') void router.push({ name: 'unlock' });
		}
	);

	// The web stores read the account from the session store. The app's
	// session cannot ask /api/auth, so the connect exchange brought the name
	// and email; the host goes on the second line. A record from before
	// knows neither: the host stands in for the name until the next connect.
	watch(
		() => session.userId,
		(id) => {
			const store = useSessionStore();
			const host = session.server ? new URL(session.server).host : '';
			const who = session.name || session.email;
			store.user = !id
				? null
				: who
					? {
							id,
							email: session.email ?? '',
							name: who,
							...(host && { host }),
						}
					: { id, email: '', ...(host && { name: host }) };
			if (id)
				void apiFetch<Instance>('/api/v1/instance')
					.then((instance) => (store.instance = instance))
					.catch(() => {});
		},
		{ immediate: true }
	);

	return router;
}
