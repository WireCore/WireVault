import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const { expo } = JSON.parse(
	readFileSync(new URL('../app.json', import.meta.url), 'utf8')
) as {
	expo: Record<string, unknown> & {
		android: {
			package: string;
			allowBackup: boolean;
			blockedPermissions: string[];
		};
		ios: { bundleIdentifier: string };
	};
};

it('names the app as the global constraints say', () => {
	expect(expo.name).toBe('WireVault');
	expect(expo.version).toBe('0.1.0');
	expect(expo.scheme).toBe('wirevault');
	expect(expo.android.package).toBe('net.wirecore.wirevault');
	expect(expo.ios.bundleIdentifier).toBe('net.wirecore.wirevault');
	expect(expo.userInterfaceStyle).toBe('automatic');
});

// Expo's template asks for overlay, vibration and storage; expo-screen-capture
// for photos, expo-camera for the microphone (videos). The app needs none of
// them; the camera (QR codes) stays. DETECT_SCREEN_CAPTURE stays:
// expo-screen-capture registers its observer on Android 14+ at start and
// throws without it; it reads no user data.
it('removes every permission the app does not need', () => {
	expect([...expo.android.blockedPermissions].sort()).toEqual([
		'android.permission.READ_EXTERNAL_STORAGE',
		'android.permission.READ_MEDIA_IMAGES',
		'android.permission.RECORD_AUDIO',
		'android.permission.SYSTEM_ALERT_WINDOW',
		'android.permission.VIBRATE',
		'android.permission.WRITE_EXTERNAL_STORAGE',
	]);
	expect(expo.android).not.toHaveProperty('permissions');
});

it('keeps local data out of cloud backups', () => {
	expect(expo.android.allowBackup).toBe(false);
});
