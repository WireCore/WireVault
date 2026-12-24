import type { SendDto, SendRequestDto } from '@wirevault/client/lib/sendApi';
import { t } from '../i18n';

/// M-Send's choices for "Verfügbar für" (days; the server takes 1 to 30).
export const DAY_CHOICES = [1, 7, 14, 30];
export const MAX_VIEWS = 1000;

export const dayText = (days: number) =>
	days === 1 ? t('send.dayOne') : t('send.days', { count: String(days) });

/// "Höchstens Abrufe": empty is no limit (0), a whole number 1 to 1000 its
/// limit, anything else null (refused).
export function parseViews(text: string): number | null {
	const value = text.trim();
	if (!value) return 0;
	const n = Number(value);
	return Number.isInteger(n) && n >= 1 && n <= MAX_VIEWS ? n : null;
}

/// Sends that can still be opened (M-Sends "Aktiv"), newest first.
export const activeSends = (sends: SendDto[], now: number) =>
	sends
		.filter(
			(s) =>
				Date.parse(s.expiresAt) > now &&
				(s.maxViews === null || s.views < s.maxViews)
		)
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

const shortDay = (iso: string, locale: string) =>
	new Date(iso).toLocaleDateString(locale, {
		day: '2-digit',
		month: '2-digit',
	});

/// "bis 29.12., mit Passwort"
export const sendLine = (s: SendDto, locale: string) =>
	[
		t('sends.until', { date: shortDay(s.expiresAt, locale) }),
		...(s.password ? [t('sends.withPassword')] : []),
	].join(', ');

/// "1 von 5" with a limit, "8 Abrufe" without.
export const viewsText = (s: SendDto) =>
	s.maxViews
		? t('sends.viewsOf', {
				views: String(s.views),
				max: String(s.maxViews),
			})
		: s.views === 1
			? t('sends.viewOne')
			: t('sends.views', { count: String(s.views) });

/// "bis 29.12., 1 von 3 eingereicht"
export const requestLine = (r: SendRequestDto, locale: string) =>
	[
		t('sends.until', { date: shortDay(r.expiresAt, locale) }),
		t('sends.submitted', {
			count: String(r.submissions),
			max: String(r.maxSubmissions),
		}),
	].join(', ');

/// The submissions waiting in all requests (M-Mehr "2 neu").
export const waitingSubmissions = (requests: SendRequestDto[]) =>
	requests.reduce((sum, r) => sum + r.pending, 0);

/// "Bis 30.12.2026, höchstens 3 Abrufe, mit Passwort" under a new link.
export function linkSummary(
	send: { expiresAt: Date; maxViews: number; password: boolean },
	locale: string
) {
	const parts = [
		t('send.summaryUntil', {
			date: send.expiresAt.toLocaleDateString(locale, {
				day: '2-digit',
				month: '2-digit',
				year: 'numeric',
			}),
		}),
	];
	if (send.maxViews)
		parts.push(
			send.maxViews === 1
				? t('send.summaryViewOne')
				: t('send.summaryViews', { count: String(send.maxViews) })
		);
	if (send.password) parts.push(t('send.summaryPassword'));
	return parts.join(', ');
}
