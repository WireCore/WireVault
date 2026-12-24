import { beforeAll } from 'vitest';
import { setTranslate } from '@wirevault/client/i18n';
import { setAuthClient } from '@wirevault/client/lib/authClient';

// jsdom has none; the positioning of menus and popovers asks for it.
globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
};

// Hands the client package the web's auth client and translation as main.ts
// does. Imported in beforeAll, so a test file's vi.mock of them applies.
beforeAll(async () => {
	const { authClient } = await import('./lib/authClient');
	const { i18n } = await import('./i18n');
	setAuthClient(authClient);
	setTranslate((key) => i18n.global.t(key));
});
