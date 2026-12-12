import type { PasswordOptionsJs } from '@wirevault/core-wasm';

/// How the password generator starts: the web app's dialog
/// (GeneratorDialog.vue) and the extension's generator in registration
/// forms.
export const PASSWORD_DEFAULTS: PasswordOptionsJs = {
	length: 20,
	lower: true,
	upper: true,
	digits: true,
	symbols: true,
	avoidAmbiguous: false,
};
