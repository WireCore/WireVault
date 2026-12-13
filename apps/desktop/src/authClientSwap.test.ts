import { expect, test } from 'vitest';
import { authClientSwap, samePath } from '../authClientSwap';

const WEB = 'C:\\Projekte\\WireVault\\apps\\web\\src\\lib\\authClient.ts';
const OWN = 'C:\\Projekte\\WireVault\\apps\\desktop\\src\\authClient.ts';

test("Windows paths match Vite's forward-slash ids", () => {
	expect(
		samePath('C:/Projekte/WireVault/apps/web/src/lib/authClient.ts', WEB)
	).toBe(true);
	expect(
		samePath(
			'/workspace/apps/web/src/lib/authClient.ts',
			'/workspace/apps/web/src/lib/authClient.ts'
		)
	).toBe(true);
	expect(
		samePath(
			'C:/Projekte/WireVault/packages/client/src/lib/authClient.ts',
			WEB
		)
	).toBe(false);
});

// The plugin's hooks, called as Vite would.
function run(resolvedId: string) {
	const plugin = authClientSwap(WEB, OWN);
	const resolveId = plugin.resolveId as (
		this: unknown,
		source: string,
		importer: string,
		options: object
	) => Promise<string | null>;
	const generateBundle = plugin.generateBundle as (this: unknown) => void;
	const context = {
		resolve: () => Promise.resolve({ id: resolvedId }),
		error: (message: string) => {
			throw new Error(message);
		},
	};
	return {
		resolve: (source: string) =>
			resolveId.call(context, source, 'C:/x/OrgSettings.vue', {}),
		finish: () => generateBundle.call(context),
	};
}

test('on Windows the web client is swapped and the build goes on', async () => {
	const hooks = run('C:/Projekte/WireVault/apps/web/src/lib/authClient.ts');
	expect(await hooks.resolve('../../lib/authClient')).toBe(OWN);
	expect(() => hooks.finish()).not.toThrow();
});

test('a build in which the swap never applied fails', async () => {
	const hooks = run(
		'C:/Projekte/WireVault/packages/client/src/lib/authClient.ts'
	);
	expect(await hooks.resolve('../lib/authClient')).toBeNull();
	expect(() => hooks.finish()).toThrow(/authClient/);
});
