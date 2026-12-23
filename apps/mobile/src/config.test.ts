import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const { expo } = JSON.parse(
	readFileSync(new URL('../app.json', import.meta.url), 'utf8')
) as {
	expo: Record<string, unknown> & {
		android: { package: string; blockedPermissions: string[] };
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

// DETECT_SCREEN_CAPTURE stays: expo-screen-capture registers its observer on
// Android 14+ at start and throws without it; it reads no user data.
it('keeps the photo and storage permissions of expo-screen-capture out', () => {
	expect(expo.android.blockedPermissions).toEqual(
		expect.arrayContaining([
			'android.permission.READ_EXTERNAL_STORAGE',
			'android.permission.READ_MEDIA_IMAGES',
		])
	);
});
