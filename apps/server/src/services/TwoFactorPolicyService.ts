import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

const SETTING = 'require-2fa';

/// Whether the instance admin demands a second factor from every account.
export async function isRequired(): Promise<boolean> {
	const row = await prisma.instanceSetting.findUnique({
		where: { key: SETTING },
	});
	return row?.value === 'true';
}

/// An account has a second factor when TOTP is on or it has a passkey.
export async function hasSecondFactor(userId: string): Promise<boolean> {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: { twoFactorEnabled: true },
	});
	if (user?.twoFactorEnabled) return true;
	return (await prisma.passkey.count({ where: { userId } })) > 0;
}

/// 403 A-2FA while `require-2fa` is on and the account has no second factor.
export async function assertSecondFactor(userId: string): Promise<void> {
	if ((await isRequired()) && !(await hasSecondFactor(userId))) {
		throw new HttpError(403, ErrorCodes.TWO_FACTOR_REQUIRED);
	}
}

/// Switches `require-2fa`. Turning it on needs the admin's own second factor,
/// so that he does not lock himself out (409 A-2FS).
export async function setRequired(adminId: string, enabled: boolean) {
	if (enabled && !(await hasSecondFactor(adminId))) {
		throw new HttpError(409, ErrorCodes.TWO_FACTOR_SELF);
	}
	const value = String(enabled);
	await prisma.instanceSetting.upsert({
		where: { key: SETTING },
		create: { key: SETTING, value },
		update: { value },
	});
}

/// TOTP, backup codes, passkeys and all sessions of `userId` are gone. The
/// shared part of the admin route and `scripts/reset-2fa.ts`.
export async function resetTwoFactor(userId: string): Promise<void> {
	await prisma.$transaction([
		prisma.twoFactor.deleteMany({ where: { userId } }),
		prisma.passkey.deleteMany({ where: { userId } }),
		prisma.user.update({
			where: { id: userId },
			data: { twoFactorEnabled: false },
		}),
		prisma.session.deleteMany({ where: { userId } }),
	]);
}
