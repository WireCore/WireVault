import type { InjectionKey } from 'vue';
import type { Router } from 'vue-router';
import { useSessionStore } from '@wirevault/client/stores/session';
import { postEndSession } from './endSession';

/// What differs between the web app and the desktop app's shell. The web app
/// provides `createWebHost`; the desktop app provides its own.
export type AppHost = {
	kind: 'web' | 'desktop';
	signOut(): Promise<void>;
	/// Opens a path of the web app (the account pages, for instance).
	openWebApp(path: string): void;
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
