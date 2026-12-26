import { expect, test, vi } from 'vitest';
import { nextTick } from 'vue';

const invoke = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { i18n } from './i18n';
import { startTrayTexts } from './tray';

test('the tray menu gets the texts of the app language, again when it changes', async () => {
	i18n.global.locale.value = 'de';
	startTrayTexts();
	expect(invoke).toHaveBeenLastCalledWith('tray_texts', {
		open: 'Öffnen',
		lock: 'Sperren',
		quit: 'Beenden',
	});
	i18n.global.locale.value = 'en';
	await nextTick();
	expect(invoke).toHaveBeenLastCalledWith('tray_texts', {
		open: 'Open',
		lock: 'Lock',
		quit: 'Quit',
	});
});
