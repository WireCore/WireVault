import {
	LocaleProvider,
	setAppearance,
	useColorScheme,
} from '@wirecore/wirelayer-native';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { useFonts } from 'expo-font';
import { getLocales } from 'expo-localization';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { createPinia, setActivePinia } from 'pinia';
import { useEffect } from 'react';
import { StatusBar, View } from 'react-native';
import { useResolveClassNames } from 'uniwind';
import '../../global.css';
import jetBrainsMono from '../../assets/fonts/JetBrainsMono-Regular.ttf';
import schibstedBold from '../../assets/fonts/SchibstedGrotesk-Bold.ttf';
import schibstedMedium from '../../assets/fonts/SchibstedGrotesk-Medium.ttf';
import schibstedRegular from '../../assets/fonts/SchibstedGrotesk-Regular.ttf';
import schibstedSemiBold from '../../assets/fonts/SchibstedGrotesk-SemiBold.ttf';
import { pickLocale, setLocale, useLocale } from '../i18n';
import { reportActivity } from '../lib/appState';
import { guardScreen } from '../lib/screen';

// The client's stores run unchanged under Hermes (docs/spikes/mobile.md,
// question 4); components read them through `useStore`.
setActivePinia(createPinia());
setLocale(pickLocale(getLocales()[0]?.languageTag));
const vault = useVaultStore();

// Bundled with the app, never loaded from Google; named as WireLayer's
// `font-*` classes expect (nativeFonts of @wirecore/wirelayer-tokens).
const fonts = {
	SchibstedGrotesk_400Regular: schibstedRegular,
	SchibstedGrotesk_500Medium: schibstedMedium,
	SchibstedGrotesk_600SemiBold: schibstedSemiBold,
	SchibstedGrotesk_700Bold: schibstedBold,
	JetBrainsMono_400Regular: jetBrainsMono,
};

export default function RootLayout() {
	const [loaded] = useFonts(fonts);
	const locale = useLocale();
	const scheme = useColorScheme();
	const theme = useNavTheme(scheme === 'dark');

	useEffect(() => setAppearance({ theme: 'wirecore', mode: 'system' }), []);
	// FLAG_SECURE / the iOS app switcher cover while unlocked.
	useEffect(() => guardScreen(vault), []);

	if (!loaded) return null;

	return (
		<LocaleProvider locale={locale}>
			<ThemeProvider value={theme}>
				<StatusBar
					barStyle={
						scheme === 'dark' ? 'light-content' : 'dark-content'
					}
				/>
				{/* Any touch counts as activity for the auto-lock. */}
				<View className="flex-1" onTouchStart={reportActivity}>
					<Stack screenOptions={{ headerShown: false }} />
				</View>
			</ThemeProvider>
		</LocaleProvider>
	);
}

/// The navigation's screen colours from the WireLayer tokens; otherwise
/// every screen keeps React Navigation's light background.
function useNavTheme(dark: boolean) {
	const base = dark ? DarkTheme : DefaultTheme;
	const background = useResolveClassNames('bg-bg').backgroundColor as string;
	const text = useResolveClassNames('text-fg').color as string;
	const border = useResolveClassNames('border-line').borderColor as string;
	return {
		...base,
		colors: {
			...base.colors,
			primary: text,
			background,
			card: background,
			text,
			border,
		},
	};
}
