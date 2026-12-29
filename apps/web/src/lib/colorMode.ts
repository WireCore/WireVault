// Light, dark or as the system, per device. WireLayer reads `data-mode` on the
// root element; without one it follows the system.
const KEY = 'wirevault.mode';

export const COLOR_MODES = ['system', 'light', 'dark'] as const;
export type ColorMode = (typeof COLOR_MODES)[number];

export function colorMode(): ColorMode {
	const stored = localStorage.getItem(KEY);
	return stored === 'light' || stored === 'dark' ? stored : 'system';
}

export function setColorMode(mode: ColorMode) {
	if (mode === 'system') {
		localStorage.removeItem(KEY);
		delete document.documentElement.dataset.mode;
	} else {
		localStorage.setItem(KEY, mode);
		document.documentElement.dataset.mode = mode;
	}
}
