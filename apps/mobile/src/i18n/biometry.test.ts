/* eslint-disable security/detect-object-injection -- the two locales of a fixed list */
import { expect, it, vi } from 'vitest';
import { biometry as ios } from './biometry.ios';

// The app as Metro builds it for iOS.
vi.mock('./biometry', () => import('./biometry.ios'));

const { dictionaries, setLocale, t } = await import('./index');

// Key fingerprints, not the phone's sensor.
const KEYS = ['item.sshFingerprint', 'share.compare', 'org.recoveryText'];
const FINGER = /Fingerabdr|fingerprint/i;

it('says Face ID on iOS wherever Android names the fingerprint', () => {
	for (const locale of ['de', 'en'] as const) {
		const sensor = Object.entries(dictionaries[locale])
			.filter(([key, text]) => FINGER.test(text) && !KEYS.includes(key))
			.map(([key]) => key)
			.sort();
		expect(Object.keys(ios[locale]).sort(), locale).toEqual(sensor);
		for (const text of Object.values(ios[locale])) {
			expect(text).toMatch(/Face ID/);
			expect(text).not.toMatch(FINGER);
		}
	}
	setLocale('de');
	expect(t('unlock.biometric')).toBe('Mit Face ID entsperren');
	expect(t('settings.biometricText')).toBe(
		'Das Master-Passwort geht weiterhin.'
	);
	setLocale('en');
	expect(t('biometric.enable')).toBe('Turn on Face ID');
	setLocale('de');
});
