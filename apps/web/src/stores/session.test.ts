import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const order: string[] = [];
const lockAll = vi.hoisted(() => vi.fn());
const signOut = vi.hoisted(() => vi.fn());
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: { lockAll } }));
vi.mock('../lib/keysApi', () => ({}));
vi.mock('../lib/authClient', () => ({ authClient: { signOut } }));

import { useSessionStore } from './session';

beforeEach(() => {
	order.length = 0;
	setActivePinia(createPinia());
	lockAll.mockReset().mockImplementation(async () => void order.push('lock'));
	signOut.mockReset().mockImplementation(async () => void order.push('out'));
});

test('sign-out calls lockAll before better-auth signOut', async () => {
	const session = useSessionStore();
	session.user = { id: 'u', email: 'a@b.c' };
	await session.signOut();
	expect(order).toEqual(['lock', 'out']);
	expect(session.user).toBeNull();
});

test('sign-out still signs out when locking fails (no WASM)', async () => {
	lockAll.mockRejectedValue(new Error('wasm failed'));
	const session = useSessionStore();
	session.user = { id: 'u', email: 'a@b.c' };
	await session.signOut().catch(() => {});
	expect(signOut).toHaveBeenCalledOnce();
	expect(session.user).toBeNull();
});
