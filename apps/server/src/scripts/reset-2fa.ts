// Emergency exit for a locked-out account (e.g. the only admin):
// `node apps/server/dist/scripts/reset-2fa.js <email>`, run in the container.
import prisma from 'database';
import { resetTwoFactor } from 'services/TwoFactorPolicyService';

const email = process.argv[2];
if (!email) {
	process.stderr.write(
		'Usage: node apps/server/dist/scripts/reset-2fa.js <email>' + '\n'
	);
	process.exit(1);
}
// better-auth stores the address in lower case.
const user = await prisma.user.findUnique({
	where: { email: email.toLowerCase() },
	select: { id: true },
});
if (!user) {
	process.stderr.write(`No account with the email ${email}` + '\n');
	process.exit(1);
}
await resetTwoFactor(user.id);
process.stdout.write(
	`Two-factor sign-in reset for ${email}; all sessions ended.` + '\n'
);
await prisma.$disconnect();
