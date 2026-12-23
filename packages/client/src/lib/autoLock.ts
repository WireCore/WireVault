let page = true;

/// `createClient({ autoLock })`: whether unlocking starts the page's idle
/// timer (`stores/vault.ts`). The desktop app locks from Rust instead.
export const setPageAutoLock = (on: boolean) => void (page = on);
export const pageAutoLock = () => page;

/// What the idle timer needs from a host without a DOM (the mobile app): UI
/// activity, and the app going to the background and coming back. Each
/// `on…` returns its unsubscribe. Default none: the page's events.
export type AppStateSource = {
	onActivity(listener: () => void): () => void;
	onState(listener: (state: 'active' | 'background') => void): () => void;
};

let source: AppStateSource | null = null;
export const setAppStateSource = (next: AppStateSource | null) =>
	void (source = next);
export const appStateSource = () => source;
