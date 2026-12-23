import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import type { GeneratedJs } from '@wirevault/core-wasm';

// M-Generator: the core's password and passphrase generator with the web
// app's options (GeneratorDialog.vue).

export type GeneratorOptions = {
	mode: 'password' | 'passphrase';
	length: number;
	lower: boolean;
	upper: boolean;
	digits: boolean;
	symbols: boolean;
	avoidAmbiguous: boolean;
	words: number;
	separator: string;
	capitalize: boolean;
	includeNumber: boolean;
};

export const CLASSES = ['lower', 'upper', 'digits', 'symbols'] as const;

/// As the board shows it: 20 characters, every class, no look-alikes.
export const GENERATOR_DEFAULTS: GeneratorOptions = {
	mode: 'password',
	length: 20,
	lower: true,
	upper: true,
	digits: true,
	symbols: true,
	avoidAmbiguous: true,
	words: 5,
	separator: '-',
	capitalize: false,
	includeNumber: false,
};

export function generate(o: GeneratorOptions): Promise<GeneratedJs> {
	return o.mode === 'password'
		? cryptoApi.generatePassword({
				length: o.length,
				lower: o.lower,
				upper: o.upper,
				digits: o.digits,
				symbols: o.symbols,
				avoidAmbiguous: o.avoidAmbiguous,
			})
		: cryptoApi.generatePassphrase({
				words: o.words,
				separator: o.separator,
				capitalize: o.capitalize,
				includeNumber: o.includeNumber,
			});
}

/// The only character class still on cannot be switched off.
export const isLastClass = (
	o: GeneratorOptions,
	key: (typeof CLASSES)[number]
) => o[key] && CLASSES.filter((k) => o[k]).length === 1;

/// The value in runs of symbols and the rest: the board marks symbols.
export function runs(value: string) {
	const out: { text: string; symbol: boolean }[] = [];
	for (const ch of value) {
		const symbol = !/[\p{L}\p{N}]/u.test(ch);
		const last = out.at(-1);
		if (last?.symbol === symbol) last.text += ch;
		else out.push({ text: ch, symbol });
	}
	return out;
}
