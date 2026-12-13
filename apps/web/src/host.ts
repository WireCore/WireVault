import { inject, type Component, type InjectionKey } from 'vue';
import { useRouter, type Router } from 'vue-router';
import { useSessionStore } from '@wirevault/client/stores/session';
import { postEndSession } from './endSession';

/// What differs between the web app and the desktop app's shell. The web app
/// provides `createWebHost`; the desktop app provides its own.
export type AppHost = {
	kind: 'web' | 'desktop';
	signOut(): Promise<void>;
	/// The sign-out button's text key (`home.signOut` by default).
	signOutLabel?: string;
	/// Opens a path of the web app (the account pages, for instance).
	openWebApp(path: string): void;
	/// Shown on the unlock page below the password form (the desktop app's
	/// Windows Hello button); the web app has none.
	unlockExtra?: Component;
};

export const appHostKey: InjectionKey<AppHost> = Symbol('appHost');

export function createWebHost(router: Router): AppHost {
	return {
		kind: 'web',
		async signOut() {
			const end = await useSessionStore().signOut();
			// `wirecloud` mode: WireCloud ends its session too.
			if (end) postEndSession(end);
			else await router.push({ name: 'login' });
		},
		openWebApp(path) {
			void router.push(path);
		},
	};
}

/// The host in a component: the provided one, or the web app's (tests mount
/// views without one). In the desktop app, what needs a fresh cookie session
/// or `/api/auth` opens the web app instead (`OpenInWebApp`).
export const useAppHost = (): AppHost =>
	inject(appHostKey, () => createWebHost(useRouter()), true);
