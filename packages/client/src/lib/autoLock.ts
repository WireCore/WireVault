let page = true;

/// `createClient({ autoLock })`: whether unlocking starts the page's idle
/// timer (`stores/vault.ts`). The desktop app locks from Rust instead.
export const setPageAutoLock = (on: boolean) => void (page = on);
export const pageAutoLock = () => page;
