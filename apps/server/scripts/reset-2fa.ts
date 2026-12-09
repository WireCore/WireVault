// Emergency exit for a locked-out account (e.g. the only admin):
// `npm run reset-2fa -w @wirevault/server -- <email>`, run in the container.
import prisma from 'database';
import { resetTwoFactor } from 'services/TwoFactorPolicyService';

const email = process.argv[2];
if (!email) {
	process.stderr.write(
		'Usage: npm run reset-2fa -w @wirevault/server -- <email>' + '\n'
	);
	process.exit(1);
}
const user = await prisma.user.findUnique({
	where: { email },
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
