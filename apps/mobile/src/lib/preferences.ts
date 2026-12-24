import { setAppearance } from '@wirecore/wirelayer-native';
import { getLocales } from 'expo-localization';
import { pickLocale, setLocale, type Locale } from '../i18n';
import { APPEARANCE, LANGUAGE } from './storage';

/// M-Einstellungen "Darstellung" and "Sprache": settings of this device
/// (they survive a disconnect), "System" unless chosen.
export const APPEARANCES = ['system', 'light', 'dark'] as const;
export type Appearance = (typeof APPEARANCES)[number];
export const LANGUAGES = ['system', 'de', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

const stored = <T extends string>(key: string, choices: readonly T[]) => {
	const value = localStorage.getItem(key) as T | null;
	return value && choices.includes(value) ? value : choices[0];
};

export const appearance = () => stored(APPEARANCE, APPEARANCES);
export const language = () => stored(LANGUAGE, LANGUAGES);

export function setAppearanceChoice(choice: Appearance) {
	localStorage.setItem(APPEARANCE, choice);
	setAppearance({ theme: 'wirecore', mode: choice });
}

const deviceLocale = (): Locale => pickLocale(getLocales()[0]?.languageTag);

export function setLanguageChoice(choice: Language) {
	localStorage.setItem(LANGUAGE, choice);
	setLocale(choice === 'system' ? deviceLocale() : choice);
}

/// At start, before the first screen.
export function applyLanguage() {
	const lang = language();
	setLocale(lang === 'system' ? deviceLocale() : lang);
}
