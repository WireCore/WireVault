import type {
	EmergencyKind,
	EmergencyState,
	OwnedContactDto,
} from '@wirevault/client/lib/emergencyApi';
import { t, type TextKey } from '../i18n';

const DAY = 86_400_000;

/// The own trusted people who asked for access and wait (M-Notfall's card
/// above the lists, M-Mehr's "1 Anfrage").
export const askingContacts = (contacts: OwnedContactDto[]) =>
	contacts.filter((c) => c.state === 'requested' && c.waitEndsAt);

/// Whole days until `iso`, at least 0 ("in 5 Tagen").
export const daysUntil = (iso: string, now: number) =>
	Math.max(0, Math.ceil((Date.parse(iso) - now) / DAY));

/// The name to show; the address while no account answered the invitation.
export const contactName = (c: OwnedContactDto) =>
	c.grantee?.name || c.grantee?.email || c.email;

/// "Lene" of "Lene Marquardt" ("Lene möchte Zugriff"); an address stays.
export const firstName = (name: string) =>
	name.includes('@') ? name : (name.trim().split(/\s+/)[0] ?? name);

/// "Ansehen, 7 Tage Wartezeit"
export const accessLine = (kind: EmergencyKind, waitDays: number) =>
	`${t(`emergency.kinds.${kind}` as TextKey)}, ${
		waitDays === 1
			? t('emergency.waitOne')
			: t('emergency.wait', { count: String(waitDays) })
	}`;

/// The badge colour of a state: asked is a warning, usable is fine.
export const stateVariant = (
	state: EmergencyState
): 'warn' | 'success' | 'soft' =>
	state === 'requested'
		? 'warn'
		: state === 'ready' || state === 'granted'
			? 'success'
			: 'soft';
