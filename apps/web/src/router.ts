import {
	createRouter,
	createWebHistory,
	type RouteLocationNormalized,
	type RouterHistory,
} from 'vue-router';
import { watch } from 'vue';
import { ApiError } from '@wirevault/client/lib/errors';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

const vaultView = () => import('./views/VaultView.vue');

/// `resume`: tries to open the locked vault without the master password when
/// the page has just loaded (lib/handover.ts).
export function createAppRouter(
	history: RouterHistory = createWebHistory(),
	resume?: () => Promise<void>
) {
	const router = createRouter({
		history,
		routes: [
			{
				path: '/setup',
				name: 'setup',
				meta: { local: true },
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
				meta: { guest: true, local: true },
				component: () => import('./views/RegisterView.vue'),
			},
			{
				path: '/master-password',
				name: 'master-password',
				component: () => import('./views/MasterPasswordView.vue'),
			},
			{
				path: '/recovery-codes',
				name: 'recovery-codes',
				component: () => import('./views/RecoveryCodesView.vue'),
			},
			{
				path: '/unlock',
				name: 'unlock',
				component: () => import('./views/UnlockView.vue'),
			},
			{
				path: '/recover',
				name: 'recover',
				component: () => import('./views/RecoverView.vue'),
			},
			{
				path: '/recovery-wait',
				name: 'recovery-wait',
				component: () => import('./views/RecoveryWaitView.vue'),
			},
			{
				path: '/offline',
				name: 'offline',
				component: () => import('./views/OfflineView.vue'),
			},
			{
				path: '/reset-password/:token',
				name: 'reset-password',
				meta: { public: true, local: true },
				component: () => import('./views/ResetPasswordView.vue'),
			},
			{
				path: '/two-factor-setup',
				name: 'two-factor-setup',
				meta: { local: true },
				component: () => import('./views/TwoFactorSetupView.vue'),
			},
			{
				path: '/settings',
				name: 'settings',
				component: () => import('./views/SettingsView.vue'),
			},
			{
				path: '/admin',
				name: 'admin',
				meta: { admin: true, local: true },
				component: () => import('./views/AdminView.vue'),
			},
			{
				path: '/health',
				name: 'health',
				component: () => import('./views/HealthView.vue'),
			},
			{
				path: '/generator',
				name: 'generator',
				component: () => import('./views/GeneratorView.vue'),
			},
			{
				path: '/duplicates',
				name: 'duplicates',
				component: () => import('./views/DuplicatesView.vue'),
			},
			{
				path: '/transfer',
				name: 'transfer',
				component: () => import('./views/TransferView.vue'),
			},
			{
				path: '/sends',
				name: 'sends',
				component: () => import('./views/SendsView.vue'),
			},
			{
				// The mails of emergency access link here.
				path: '/emergency',
				name: 'emergency',
				component: () => import('./views/EmergencyView.vue'),
			},
			{
				path: '/emergency/:contactId',
				name: 'emergency-vault',
				component: () => import('./views/EmergencyVaultView.vue'),
			},
			{
				path: '/orgs',
				name: 'orgs',
				component: () => import('./views/OrgsView.vue'),
			},
			{
				path: '/orgs/:orgId',
				name: 'org',
				component: () => import('./views/OrgView.vue'),
			},
			{
				// Signed-out visitors sign in or register here first.
				path: '/invite/org/:invitationId',
				name: 'org-invite',
				meta: { guestOk: true, local: true },
				component: () => import('./views/OrgInviteView.vue'),
			},
			{
				// Opened by the browser extension; hands it its own session.
				path: '/connect-extension',
				name: 'connect-extension',
				component: () => import('./views/ConnectExtensionView.vue'),
			},
			{
				// Opened by the desktop app; hands it a one-time code.
				path: '/connect-desktop',
				name: 'connect-desktop',
				component: () => import('./views/ConnectDesktopView.vue'),
			},
			{
				// Opened by `wirevault login`; hands the CLI a one-time code.
				path: '/connect-cli',
				name: 'connect-cli',
				component: () => import('./views/ConnectCliView.vue'),
			},
			{
				// Opened by the mobile app; hands it a one-time code.
				path: '/connect-mobile',
				name: 'connect-mobile',
				component: () => import('./views/ConnectMobileView.vue'),
			},
			{ path: '/', name: 'home', component: vaultView },
			{ path: '/items/:id', name: 'item', component: vaultView },
			{ path: '/:rest(.*)*', redirect: '/' },
		],
	});

	router.beforeEach(async (to) => {
		if (to.name === 'offline') return true;
		try {
			return await check(to);
		} catch (error) {
			// An expired session was already handled by the 401 handler.
			if (error instanceof ApiError && error.status === 401)
				return { name: 'login' };
			// Network or server failure: say so, with a way to try again.
			return { name: 'offline', query: { to: to.fullPath } };
		}
	});

	async function check(to: RouteLocationNormalized) {
		const session = useSessionStore();
		// Reload after a navigation that follows a sign-in or setup.
		if (!session.loaded) await session.load();

		if (session.instance?.registration === 'setup') {
			return to.name === 'setup' ? true : { name: 'setup' };
		}
		// `wirecloud` mode: accounts, their second factor, invitations and the
		// administration are WireCloud's (the server answers 403 A-OFF).
		if (to.name === 'setup' || (session.wirecloud && to.meta.local))
			return { name: session.user ? 'home' : 'login' };
		if (to.meta.public) return true;
		if (!session.user)
			return to.meta.guest || to.meta.guestOk
				? true
				: {
						name: 'login',
						// The desktop app's port, state and challenge must survive.
						query:
							to.name === 'connect-desktop' ||
							to.name === 'connect-mobile' ||
							to.name === 'connect-cli'
								? { to: to.fullPath }
								: {},
					};
		// The instance requires 2FA and the account has none: only the setup.
		if (
			session.instance?.require2fa &&
			!session.hasSecondFactor &&
			!session.passkeysUnknown &&
			to.name !== 'two-factor-setup'
		)
			return {
				name: 'two-factor-setup',
				query: to.name === 'login' ? {} : { to: to.fullPath },
			};
		if (to.meta.guest) return { name: 'home' };
		if (to.meta.admin && session.user.instanceRole !== 'admin')
			return { name: 'home' };

		// The client sessions need a fresh sign-in, not the vault keys.
		if (
			to.name === 'two-factor-setup' ||
			to.name === 'connect-extension' ||
			to.name === 'connect-desktop' ||
			to.name === 'connect-mobile' ||
			to.name === 'connect-cli'
		)
			return true;

		const vault = useVaultStore();
		if (!vault.checked) {
			await vault.init();
			if (vault.status === 'locked') await resume?.();
		}
		// Right after setup the codes must be confirmed first.
		const target = vault.recoveryCodes.length
			? 'recovery-codes'
			: vault.status === 'no-keys'
				? 'master-password'
				: vault.status === 'locked'
					? to.name === 'recover' || to.name === 'recovery-wait'
						? to.name
						: 'unlock'
					: [
								'master-password',
								'recovery-codes',
								'unlock',
								'recover',
								'recovery-wait',
						  ].includes(to.name as string)
						? 'home'
						: to.name;
		// The invitation page comes back after the key setup or unlock.
		return target === to.name
			? true
			: {
					name: target,
					query: to.name === 'org-invite' ? { to: to.fullPath } : {},
				};
	}

	// Locking (idle timeout, hidden tab) leaves the current page.
	watch(
		() => useVaultStore().status,
		(status) => {
			if (status === 'locked') void router.push({ name: 'unlock' });
		}
	);

	return router;
}
