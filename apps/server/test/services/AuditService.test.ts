import { expect, test, vi } from 'vitest';
import prismaMock from '../helpers/prisma';
import { record } from '../../src/services/AuditService';

test('AuditService.record writes in the given transaction and never stores fields named envelope, privateWrap or name', async () => {
	const tx = { auditEvent: { create: vi.fn() } };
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
