import { expect, test } from 'vitest';
import {
	BACKOFF_MS,
	GIVE_UP_MS,
	nextAttempt,
	payload,
	sign,
} from '../../src/services/WebhookService';

const MIN = 60_000;

test('the signature is HMAC-SHA256 over timestamp.body (vector from Python hmac)', () => {
	expect(sign('wvh_test', '1766484000', '{"kind":"webhook.test"}')).toBe(
		'sha256=03b38bbc8196fdfbbf47cdba6f8a4a5152eaa70a23eff97fdc921a03f17398db'
	);
});

test('the payload carries the allow-listed fields only, never free text of an event', () => {
	const body = payload({
		id: 'event-1',
		orgId: 'org-1',
		actorUserId: 'user-1',
		action: 'item.grant.create',
		targetType: 'item',
		targetId: 'item-1',
		data: {
			itemId: 'item-1',
			memberId: 'member-1',
			vaultId: 'not an id: Bank logins',
			name: 'Bank logins',
			email: 'bob@example.com',
			note: 'password hunter2',
			teamId: { nested: 'x' },
			role: 'read',
		},
		ip: '203.0.113.7',
		createdAt: new Date('2026-12-23T10:00:00Z'),
	});
	expect(body).toEqual({
		id: 'event-1',
		kind: 'item.grant.create',
		time: '2026-12-23T10:00:00.000Z',
		orgId: 'org-1',
		actorId: 'user-1',
		target: { type: 'item', id: 'item-1' },
		related: { itemId: 'item-1', memberId: 'member-1' },
		ip: '203.0.113.7',
	});
	const text = JSON.stringify(body);
	for (const secret of ['Bank', 'bob@', 'hunter2', 'read', 'nested']) {
		expect(text).not.toContain(secret);
	}
});

test('a target id that is no id (an address, say) stays out', () => {
	const body = payload({
		id: 'e',
		orgId: null,
		actorUserId: null,
		action: 'member.invite',
		targetType: 'invitation',
		targetId: 'bob@example.com',
		ip: null,
		createdAt: new Date(0),
	});
	expect(body.target).toEqual({ type: 'invitation', id: null });
	expect(body.related).toEqual({});
});

test('retries back off 1, 5, 15, 60, 120, then every 240 minutes, for 24 hours at most', () => {
	expect(BACKOFF_MS).toEqual([1, 5, 15, 60, 120, 240].map((m) => m * MIN));
	const created = new Date('2026-12-23T00:00:00Z');
	let at = created;
	const waits: number[] = [];
	for (let attempts = 1; ; attempts++) {
		const next = nextAttempt(created, attempts, at);
		if (!next) break;
		waits.push((+next - +at) / MIN);
		at = next;
	}
	expect(waits).toEqual([1, 5, 15, 60, 120, 240, 240, 240, 240, 240]);
	expect(+at - +created).toBeLessThanOrEqual(GIVE_UP_MS);
	// The next would be past 24 hours: given up.
	expect(+at + 240 * MIN - +created).toBeGreaterThan(GIVE_UP_MS);
});
