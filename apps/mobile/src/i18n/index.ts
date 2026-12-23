import { useSyncExternalStore } from 'react';
import { de } from './de';
import { en } from './en';

export const dictionaries = { de, en };
export type Locale = keyof typeof dictionaries;
export type TextKey = keyof typeof de;

let locale: Locale = 'de';
const listeners = new Set<() => void>();

/// The device's language if the app has it, German otherwise.
export function pickLocale(device: string | null | undefined): Locale {
	const lang = device?.slice(0, 2);
	return lang === 'en' ? 'en' : 'de';
}

export function setLocale(next: Locale): void {
	if (next === locale) return;
	locale = next;
	listeners.forEach((listener) => listener());
}

/// The text in the current language; `{name}` is replaced from `params`.
export function t(key: TextKey, params: Record<string, string> = {}): string {
	return dictionaries[locale][key].replace(
		/\{(\w+)\}/g,
		(_, name: string) => params[name] ?? `{${name}}`
	);
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => void listeners.delete(listener);
}

/// The current language; renders the screen again when it changes.
export function useLocale(): Locale {
	return useSyncExternalStore(subscribe, () => locale);
}
