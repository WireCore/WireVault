import type { biometry as android } from './biometry';

/// iOS unlocks with Face ID: its name where Android's texts name the
/// fingerprint (Metro takes this file on iOS).
export const biometry: typeof android = {
	de: {
		'unlock.biometric': 'Mit Face ID entsperren',
		'unlock.changed':
			'Dein Master-Passwort, dein Kontoschlüssel oder Face ID des Telefons haben sich geändert. Face ID ist deshalb aus. Entsperre mit deinem Master-Passwort und schalte es in den Einstellungen wieder ein.',
		'unlock.biometricFailed':
			'Das Entsperren mit Face ID hat nicht geklappt. Entsperre mit deinem Master-Passwort.',
		'biometric.text':
			'Öffne WireVault mit Face ID. Das Master-Passwort brauchst du nur noch nach einem Neustart.',
		'biometric.enable': 'Face ID einschalten',
		'settings.biometric': 'Mit Face ID entsperren',
		'settings.biometricFailed': 'Face ID ließ sich nicht einschalten.',
		'passkey.finger': 'Bestätige mit Face ID',
	},
	en: {
		'unlock.biometric': 'Unlock with Face ID',
		'unlock.changed':
			"Your master password, your account key or the phone's Face ID changed, so Face ID is off. Unlock with your master password and turn it on again in the settings.",
		'unlock.biometricFailed':
			'Unlocking with Face ID did not work. Unlock with your master password.',
		'biometric.text':
			'Open WireVault with Face ID. You only need the master password after a restart.',
		'biometric.enable': 'Turn on Face ID',
		'settings.biometric': 'Unlock with Face ID',
		'settings.biometricFailed': 'Face ID could not be turned on.',
		'passkey.finger': 'Confirm with Face ID',
	},
};
