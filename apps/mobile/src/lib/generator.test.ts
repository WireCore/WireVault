import { beforeEach, expect, it, vi } from 'vitest';

const crypto = vi.hoisted(() => ({
	generatePassword: vi.fn(),
	generatePassphrase: vi.fn(),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));

const { GENERATOR_DEFAULTS, generate, isLastClass, runs } =
	await import('./generator');

beforeEach(() => vi.clearAllMocks());

it('starts as the board: 20 characters, every class, no look-alikes', () => {
	expect(GENERATOR_DEFAULTS).toMatchObject({
		mode: 'password',
		length: 20,
		lower: true,
		upper: true,
		digits: true,
		symbols: true,
		avoidAmbiguous: true,
	});
});

it('hands the password options to the core, and only those', async () => {
	await generate({ ...GENERATOR_DEFAULTS, length: 32, symbols: false });
	expect(crypto.generatePassword).toHaveBeenCalledWith({
		length: 32,
		lower: true,
		upper: true,
		digits: true,
		symbols: false,
		avoidAmbiguous: true,
	});
	expect(crypto.generatePassphrase).not.toHaveBeenCalled();
});

it('hands the passphrase options to the core, and only those', async () => {
	await generate({
		...GENERATOR_DEFAULTS,
		mode: 'passphrase',
		words: 6,
		separator: '.',
		capitalize: true,
	});
	expect(crypto.generatePassphrase).toHaveBeenCalledWith({
		words: 6,
		separator: '.',
		capitalize: true,
		includeNumber: false,
	});
	expect(crypto.generatePassword).not.toHaveBeenCalled();
});

it('keeps the last character class on', () => {
	const one = {
		...GENERATOR_DEFAULTS,
		lower: false,
		upper: false,
		symbols: false,
	};
	expect(isLastClass(one, 'digits')).toBe(true);
	expect(isLastClass(one, 'lower')).toBe(false);
	expect(isLastClass(GENERATOR_DEFAULTS, 'digits')).toBe(false);
});

it('splits the value into runs of symbols and the rest', () => {
	expect(runs('v8#Tq2m!_Lz')).toEqual([
		{ text: 'v8', symbol: false },
		{ text: '#', symbol: true },
		{ text: 'Tq2m', symbol: false },
		{ text: '!_', symbol: true },
		{ text: 'Lz', symbol: false },
	]);
	expect(runs('')).toEqual([]);
});
