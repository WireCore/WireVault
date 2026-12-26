import { watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { i18n } from './i18n';

/// The tray menu's texts in the app's language, sent at the start and on
/// every change of the language (Rust builds the menu in German).
export function startTrayTexts() {
	const { t, locale } = i18n.global;
	watch(
		locale,
		() =>
			void invoke('tray_texts', {
				open: t('desktop.tray.open'),
				lock: t('desktop.tray.lock'),
				quit: t('desktop.tray.quit'),
			}).catch(() => {}), // cosmetic: the menu stays German
		{ immediate: true }
	);
}
