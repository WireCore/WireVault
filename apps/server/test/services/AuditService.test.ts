import { expect, test, vi } from 'vitest';
import prismaMock from '../helpers/prisma';
import { record } from '../../src/services/AuditService';

test('AuditService.record writes in the given transaction and never stores fields named envelope, privateWrap or name', async () => {
	const tx = {
		auditEvent: { create: vi.fn(async () => ({ createdAt: new Date() })) },
		$executeRaw: vi.fn(async () => 0),
	};
	const request = {
		ip: '203.0.113.7',
		headers: { 'user-agent': 'x'.repeat(300) },
	};

	await record(tx as never, {
		orgId: 'org-1',
		actorUserId: 'user-1',
		action: 'vault.grant',
		targetType: 'vault',
		targetId: 'vault-1',
		data: {
			role: 'read',
			envelope: 'wv1.x25519-xc20p.a.b.c',
			name: 'Secret vault',
			grantee: { memberId: 'm-1', privateWrap: 'wv1.xc20p.a.b' },
		},
		request,
	});

	expect(prismaMock.auditEvent.create).not.toHaveBeenCalled();
	expect(tx.auditEvent.create).toHaveBeenCalledWith({
		data: {
			orgId: 'org-1',
			actorUserId: 'user-1',
			action: 'vault.grant',
			targetType: 'vault',
			targetId: 'vault-1',
			data: { role: 'read', grantee: { memberId: 'm-1' } },
			ip: '203.0.113.7',
			userAgent: 'x'.repeat(255),
		},
	});
});

test('AuditService.record puts the event into the outbox of the enabled webhooks of its scope, in the same transaction', async () => {
	const createdAt = new Date('2026-12-23T10:00:00Z');
	const executeRaw = vi.fn(async () => 2);
	const tx = {
		auditEvent: {
			create: vi.fn(async () => ({
				id: 'event-1',
				orgId: 'org-1',
				actorUserId: 'user-1',
				action: 'vault.delete',
				targetType: 'vault',
				targetId: 'vault-1',
				data: { vaultId: 'vault-1', name: 'Secret vault' },
				ip: '203.0.113.7',
				userAgent: 'ua',
				createdAt,
			})),
		},
		$executeRaw: executeRaw,
	};

	await record(tx as never, {
		orgId: 'org-1',
		actorUserId: 'user-1',
		action: 'vault.delete',
	});

	expect(prismaMock.auditEvent.create).not.toHaveBeenCalled();
	// One INSERT … SELECT from the enabled webhooks of the event's scope.
	const [strings, body, orgId] = executeRaw.mock.calls[0] as unknown as [
		string[],
		string,
		string,
	];
	expect(strings.join('?')).toMatch(
		/INSERT INTO WebhookDelivery[\s\S]*FROM Webhook[\s\S]*orgId <=> \?[\s\S]*enabled = 1/
	);
	expect(orgId).toBe('org-1');
	expect(JSON.parse(body)).toEqual({
		id: 'event-1',
		kind: 'vault.delete',
		time: '2026-12-23T10:00:00.000Z',
		orgId: 'org-1',
		actorId: 'user-1',
		target: { type: 'vault', id: 'vault-1' },
		related: { vaultId: 'vault-1' },
		ip: '203.0.113.7',
	});
});
