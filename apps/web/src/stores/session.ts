import { defineStore } from 'pinia';
import { ref } from 'vue';
import { authClient } from '../lib/authClient';
import { useVaultStore } from './vault';

export type Instance = {
	registration: 'setup' | 'invite' | 'open';
	mail: boolean;
};
export type SessionUser = {
	id: string;
	email: string;
	name?: string;
	instanceRole?: string;
	twoFactorEnabled?: boolean;
};

export const useSessionStore = defineStore('session', () => {
	const user = ref<SessionUser | null>(null);
	const instance = ref<Instance | null>(null);
	const loaded = ref(false);

	async function load() {
		const [session, response] = await Promise.all([
			authClient.getSession(),
			fetch('/api/v1/instance'),
		]);
		user.value = (session.data?.user as SessionUser | undefined) ?? null;
		instance.value = response.ok
			? ((await response.json()) as Instance)
			: null;
		loaded.value = true;
	}

	async function signOut() {
		const vault = useVaultStore();
		// Signing out must not depend on the WASM worker.
		try {
			await vault.lock();
		} finally {
			vault.reset();
			await authClient.signOut();
			user.value = null;
		}
	}

	return { user, instance, loaded, load, signOut };
});
