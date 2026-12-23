import nunjucks from 'nunjucks';
import app from 'index';
import prisma from 'database';
import { sendMail } from 'lib/mailer';
import type { Locale } from 'lib/locale';

/// The mails the server sends. Each has a template per language under
/// `templates/mail/<kind>/<locale>.njk` and a subject per language here.
export type MailKind =
	| 'email-verification'
	| 'password-reset'
	| 'invitation'
	| 'organisation-invitation'
	| 'org-key-granted'
	| 'two-factor-reset'
	| RecoveryMailKind
	| EmergencyMailKind
	| SecurityMailKind
	| 'webhook-disabled';

export type SecurityMailKind =
	'security-new-device' | 'security-export' | 'security-key-proof';

type RecoveryMailKind =
	'recovery-requested' | 'recovery-request' | 'account-recovered';

export type EmergencyMailKind =
	| 'emergency-invited'
	| 'emergency-accepted'
	| 'emergency-ready'
	| 'emergency-requested'
	| 'emergency-reminder'
	| 'emergency-rejected'
	| 'emergency-granted'
	| 'emergency-revoked'
	| 'emergency-takeover';

const SUBJECTS: Record<MailKind, Record<Locale, string>> = {
	'email-verification': {
		en: 'Confirm your email address',
		de: 'E-Mail-Adresse bestätigen',
	},
	'password-reset': {
		en: 'Reset your login password',
		de: 'Login-Passwort zurücksetzen',
	},
	invitation: {
		en: 'You are invited to WireVault',
		de: 'Einladung zu WireVault',
	},
	'organisation-invitation': {
		en: 'You are invited to an organisation on WireVault',
		de: 'Einladung in eine Organisation auf WireVault',
	},
	'org-key-granted': {
		en: 'A member received the organisation key',
		de: 'Ein Mitglied hat den Organisationsschlüssel erhalten',
	},
	'two-factor-reset': {
		en: 'Your two-factor sign-in was reset',
		de: 'Deine Zwei-Faktor-Anmeldung wurde zurückgesetzt',
	},
	'recovery-requested': {
		en: 'Account recovery requested',
		de: 'Kontowiederherstellung angefragt',
	},
	'recovery-request': {
		en: 'A member asks to recover their account',
		de: 'Ein Mitglied bittet um die Wiederherstellung seines Kontos',
	},
	'account-recovered': {
		en: 'Your account was recovered',
		de: 'Dein Konto wurde wiederhergestellt',
	},
	'emergency-invited': {
		en: 'You are asked to be an emergency contact',
		de: 'Du wirst als Notfallkontakt angefragt',
	},
	'emergency-accepted': {
		en: 'Your emergency contact accepted',
		de: 'Dein Notfallkontakt hat angenommen',
	},
	'emergency-ready': {
		en: 'Emergency access is set up',
		de: 'Notfallzugriff ist eingerichtet',
	},
	'emergency-requested': {
		en: 'Urgent: emergency access to your account was requested',
		de: 'Dringend: Notfallzugriff auf dein Konto angefragt',
	},
	'emergency-reminder': {
		en: 'Reminder: emergency access to your account was requested',
		de: 'Erinnerung: Notfallzugriff auf dein Konto angefragt',
	},
	'emergency-rejected': {
		en: 'Your request for emergency access was rejected',
		de: 'Deine Anfrage auf Notfallzugriff wurde abgelehnt',
	},
	'emergency-granted': {
		en: 'Emergency access was granted',
		de: 'Notfallzugriff wurde freigegeben',
	},
	'emergency-revoked': {
		en: 'Emergency access ended',
		de: 'Notfallzugriff beendet',
	},
	'security-new-device': {
		en: 'New sign-in to your WireVault account',
		de: 'Neue Anmeldung in deinem WireVault-Konto',
	},
	'security-export': {
		en: 'Your WireVault data was exported',
		de: 'Deine WireVault-Daten wurden exportiert',
	},
	'security-key-proof': {
		en: 'Repeated failed unlock attempts on your WireVault account',
		de: 'Wiederholt fehlgeschlagene Entsperrversuche in deinem WireVault-Konto',
	},
	'webhook-disabled': {
		en: 'A WireVault webhook was switched off',
		de: 'Ein WireVault-Webhook wurde abgeschaltet',
	},
	'emergency-takeover': {
		en: 'A new master password was set through emergency access',
		de: 'Neues Master-Passwort per Notfallzugriff gesetzt',
	},
};

// Next to this file in src/ and in dist/ (the build copies the templates).
// `autoescape` is on: links and names are data, not markup.
const templates = nunjucks.configure(
	new URL('../templates', import.meta.url).pathname,
	{ autoescape: true }
);

export async function sendTemplatedMail(
	kind: MailKind,
	to: string,
	locale: Locale,
	data: Record<string, unknown>
) {
	// Service accounts have no mailbox.
	const user = await prisma.user.findUnique({
		where: { email: to },
		select: { serviceOrgId: true },
	});
	if (user?.serviceOrgId) return;
	// The emergency and security mails share one template per language, by
	// `step`.
	const group = /^(emergency|security)-/.exec(kind)?.[1];
	const step = group ? kind.slice(group.length + 1) : undefined;
	const html = templates.render(`mail/${group ?? kind}/${locale}.njk`, {
		...data,
		step,
	});
	// `kind` and `locale` are closed unions, not input.
	// eslint-disable-next-line security/detect-object-injection
	await sendMail(to, SUBJECTS[kind][locale], html);
}

/// The mail better-auth asks for after a sign-up or on request. On sign-up it
/// is not awaited: the sign-up holds the registration lock, and a slow or dead
/// mail server must neither delay nor fail it. The explicit request for a new
/// mail does await, so that its error reaches the user.
export async function sendVerificationMail(
	to: string,
	locale: Locale,
	link: string,
	onSignUp: boolean
) {
	const sending = sendTemplatedMail('email-verification', to, locale, {
		verifylink: link,
	});
	if (!onSignUp) return sending;
	sending.catch((error: unknown) =>
		app.log.error(error, 'Verification mail not sent')
	);
}

/// The invitation to an organisation. A failing mail server is logged, not
/// thrown: the invitation exists, and the inviter can still hand on the link.
export async function sendOrgInvitationMail(
	to: string,
	locale: Locale,
	data: { invitelink: string; organisation: string; inviter: string }
) {
	await sendTemplatedMail('organisation-invitation', to, locale, data).catch(
		(error: unknown) => app.log.error(error, 'Invitation mail not sent')
	);
}

/// D38: an owner or admin received the org key. Logged, not thrown: the grant
/// is committed, and the audit log has it.
export async function sendOrgKeyGrantedMail(
	to: string,
	locale: Locale,
	data: {
		organisation: string;
		member: string;
		fingerprint: string;
		granter: string;
	}
) {
	await sendTemplatedMail('org-key-granted', to, locale, data).catch(
		(error: unknown) => app.log.error(error, 'Org key mail not sent')
	);
}

/// The account recovery mails: to the account when a pending key is set up
/// and when an org restored it, to the org's key holders on a request.
/// Logged, not thrown: the change is committed, and the audit log has it.
export async function sendRecoveryMail(
	kind: RecoveryMailKind,
	to: string,
	locale: Locale,
	data: Record<string, string>
) {
	await sendTemplatedMail(kind, to, locale, data).catch((error: unknown) =>
		app.log.error(error, 'Recovery mail not sent')
	);
}

/// The emergency access mails (`EmergencyService`). Logged, not thrown: the
/// change is committed, and the audit log has it.
export async function sendEmergencyMail(
	kind: EmergencyMailKind,
	to: string,
	locale: Locale,
	data: Record<string, unknown>
) {
	await sendTemplatedMail(kind, to, locale, data).catch((error: unknown) =>
		app.log.error(error, 'Emergency mail not sent')
	);
}
