/// Languages of the mails; the web app offers the same two.
export const LOCALES = ['en', 'de'] as const;
export type Locale = (typeof LOCALES)[number];

/// `de`, `de-DE` and `DE_at` become a supported locale, anything else
/// `undefined`.
export function toLocale(value: unknown): Locale | undefined {
	if (typeof value !== 'string') return undefined;
	const primary = value.trim().toLowerCase().split(/[-_]/)[0];
	return (LOCALES as readonly string[]).includes(primary)
		? (primary as Locale)
		: undefined;
}
