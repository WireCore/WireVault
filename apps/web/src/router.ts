import { createRouter, createWebHistory, type RouterHistory } from 'vue-router';
import { useSessionStore } from './stores/session';

export function createAppRouter(history: RouterHistory = createWebHistory()) {
	const router = createRouter({
		history,
		routes: [
			{
				path: '/setup',
				name: 'setup',
				component: () => import('./views/SetupView.vue'),
			},
			{
				path: '/login',
				name: 'login',
				meta: { guest: true },
				component: () => import('./views/LoginView.vue'),
			},
			{
				path: '/register',
				name: 'register',
				meta: { guest: true },
				component: () => import('./views/RegisterView.vue'),
			},
			{
				path: '/',
				name: 'home',
				component: () => import('./views/HomeView.vue'),
			},
			{ path: '/:rest(.*)*', redirect: '/' },
		],
	});

	router.beforeEach(async (to) => {
		const session = useSessionStore();
		// Reload after a navigation that follows a sign-in or setup.
		if (!session.loaded) await session.load();

		if (session.instance?.registration === 'setup') {
			return to.name === 'setup' ? true : { name: 'setup' };
		}
		if (to.name === 'setup')
			return { name: session.user ? 'home' : 'login' };
		if (session.user) return to.meta.guest ? { name: 'home' } : true;
		return to.meta.guest ? true : { name: 'login' };
	});

	return router;
}
