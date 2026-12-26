import { expect, test } from 'vitest';
import type { ResolvedConfig } from 'vite';
import { noStrengthInBackground } from '../wxt.config';

const STRENGTH = '/repo/packages/client/src/lib/passwordStrength.ts';
const plugin = (entrypoint: string) => {
	const p = noStrengthInBackground() as unknown as {
		configResolved(config: Partial<ResolvedConfig>): void;
		load(id: string): string | undefined;
		buildEnd(): void;
	};
	p.configResolved({
		define: { 'import.meta.env.ENTRYPOINT': JSON.stringify(entrypoint) },
	});
	return p;
};

test('the background build swaps the password scoring (zxcvbn) for a stub, the popup build keeps it, and a moved file fails the build', async () => {
	const background = plugin('background');
	const stub = background.load(STRENGTH);
	expect(stub).toContain('not in the background');
	expect(stub).not.toContain('zxcvbn');
	expect(background.load('/repo/packages/client/src/lib/other.ts')).toBe(
		undefined
	);
	expect(() => background.buildEnd()).not.toThrow();

	const popup = plugin('popup');
	expect(popup.load(STRENGTH)).toBeUndefined();
	expect(() => popup.buildEnd()).not.toThrow();

	const moved = plugin('background');
	expect(() => moved.buildEnd()).toThrow('moved');
});
