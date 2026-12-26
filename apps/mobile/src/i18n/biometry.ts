import type { Locale, TextKey } from './index';

/// Texts that differ by platform. Android says "Fingerabdruck" as the
/// dictionaries do; Metro takes `biometry.ios.ts` on iOS (Face ID).
export const biometry: Record<Locale, Partial<Record<TextKey, string>>> = {
	de: {},
	en: {},
};
