import { FastifyInstance } from 'fastify';
import prisma from 'database';
import { requireAdmin, requireFreshUser } from 'services/AuthService';
import { sendTemplatedMail } from 'lib/mails';
import { toLocale } from 'lib/locale';
import { SMTP_HOST, isWireCloud } from 'globals';
import { resetTwoFactor, setRequired } from 'services/TwoFactorPolicyService';
import { create } from 'services/InviteService';
import { createLink } from 'services/PasswordResetService';
import { SWEEP_SETTING } from 'services/AttachmentService';
import {
	getStorageLimits,
	MIN_LIMIT_BYTES,
	setStorageLimits,
	STORAGE_LIMITS,
	type StorageLimits,
} from 'services/StorageService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

/// Everything here is for the instance admin.
export default (fastify: FastifyInstance) => {
	// `wirecloud` mode: accounts, invitations and the second factor belong to
	// WireCloud; there is no instance admin here.
	if (isWireCloud()) {
		fastify.all('/api/v1/admin/*', async () => {
			throw new HttpError(403, ErrorCodes.AUTH_ROUTE_DISABLED);
		});
		return;
	}
	fastify.get('/api/v1/admin/users', async (request) => {
		await requireAdmin(request);
		const users = await prisma.user.findMany({
			// Service accounts belong to their organisation.
			where: { serviceOrgId: null },
			select: {
				id: true,
				email: true,
				name: true,
				instanceRole: true,
				emailVerified: true,
				createdAt: true,
				keys: { select: { userId: true } },
				twoFactorEnabled: true,
				_count: { select: { passkeys: true } },
			},
			orderBy: { createdAt: 'asc' },
		});
		return users.map(({ keys, twoFactorEnabled, _count, ...user }) => ({
			...user,
			hasKeys: keys !== null,
			twoFactor: twoFactorEnabled || _count.passkeys > 0,
		}));
	});

	fastify.post<{ Body: { email?: string } }>(
		'/api/v1/admin/invites',
		{
			schema: {
				body: {
					type: 'object',
					properties: {
						email: {
							type: 'string',
							format: 'email',
							maxLength: 255,
						},
					},
					additionalProperties: false,
				},
			},
		},
		async (request, reply) => {
			const admin = await requireAdmin(request);
			return reply
				.status(201)
				.send(await create(admin, request.body?.email));
		}
	);

	// Open invitations only; the token is never part of the answer.
	fastify.get('/api/v1/admin/invites', async (request) => {
		await requireAdmin(request);
		return prisma.instanceInvite.findMany({
			where: { usedAt: null, expiresAt: { gt: new Date() } },
			select: {
				id: true,
				email: true,
				createdById: true,
				createdAt: true,
				expiresAt: true,
			},
			orderBy: { createdAt: 'desc' },
		});
	});

	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/admin/invites/:id',
		async (request, reply) => {
			await requireAdmin(request);
			const { count } = await prisma.instanceInvite.deleteMany({
				where: { id: request.params.id, usedAt: null },
			});
			if (count !== 1) throw new HttpError(404, ErrorCodes.NOT_FOUND);
			return reply.status(204).send();
		}
	);

	// Resets the login password only; the master password stays as it is.
	fastify.post<{ Params: { id: string } }>(
		'/api/v1/admin/users/:id/password-reset',
		async (request) => {
			await requireAdmin(request);
			return createLink(request.params.id);
		}
	);

	fastify.put<{ Body: { enabled: boolean } }>(
		'/api/v1/admin/settings/require-2fa',
		{
			schema: {
				body: {
					type: 'object',
					properties: { enabled: { type: 'boolean' } },
					required: ['enabled'],
					additionalProperties: false,
				},
			},
		},
		async (request, reply) => {
			const admin = await requireAdmin(request);
			await requireFreshUser(request);
			await setRequired(admin, request.body.enabled);
			return reply.status(204).send();
		}
	);

	// File size and storage limits for Send and attachments, in bytes.
	fastify.get('/api/v1/admin/settings/storage', async (request) => {
		await requireAdmin(request);
		return {
			limits: await getStorageLimits(),
			max: Object.fromEntries(
				Object.entries(STORAGE_LIMITS).map(([name, { max }]) => [
					name,
					max,
				])
			),
		};
	});

	// The last attachment sweep: when, and how many records lack their file
	// (never deleted by the server).
	fastify.get('/api/v1/admin/storage/sweep', async (request) => {
		await requireAdmin(request);
		const row = await prisma.instanceSetting.findUnique({
			where: { key: SWEEP_SETTING },
		});
		return row
			? (JSON.parse(row.value) as { at: string; missingFiles: number })
			: { at: null, missingFiles: 0 };
	});

	fastify.put<{ Body: StorageLimits }>(
		'/api/v1/admin/settings/storage',
		{
			schema: {
				body: {
					type: 'object',
					properties: Object.fromEntries(
						Object.entries(STORAGE_LIMITS).map(
							([name, { max }]) => [
								name,
								{
									type: 'integer',
									minimum: MIN_LIMIT_BYTES,
									maximum: max,
								},
							]
						)
					),
					required: Object.keys(STORAGE_LIMITS),
					additionalProperties: false,
				},
			},
		},
		async (request, reply) => {
			await requireAdmin(request);
			// Raising the quotas is a disk lever: like require-2fa.
			await requireFreshUser(request);
			await setStorageLimits(request.body);
			return reply.status(204).send();
		}
	);

	// The admin's own 2fa is reset with `npm run reset-2fa`.
	fastify.post<{ Params: { id: string } }>(
		'/api/v1/admin/users/:id/reset-2fa',
		async (request, reply) => {
			const admin = await requireAdmin(request);
			await requireFreshUser(request);
			if (request.params.id === admin) {
				throw new HttpError(400, ErrorCodes.INVALID_PAYLOAD);
			}
			const user = await prisma.user.findUnique({
				where: { id: request.params.id },
				select: { id: true, email: true, locale: true },
			});
			if (!user) throw new HttpError(404, ErrorCodes.NOT_FOUND);
			await resetTwoFactor(user.id);
			// Fire and forget: the reset is done, a dead mail server must not fail it.
			if (SMTP_HOST) {
				sendTemplatedMail(
					'two-factor-reset',
					user.email,
					toLocale(user.locale) ?? 'en',
					{}
				).catch((error: unknown) =>
					fastify.log.error(error, 'Reset mail not sent')
				);
			}
			return reply.status(204).send();
		}
	);
};
