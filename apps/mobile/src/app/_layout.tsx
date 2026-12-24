import {
	ConfirmDialog,
	LocaleProvider,
	setAppearance,
	useColorScheme,
} from '@wirecore/wirelayer-native';
import { useFonts } from 'expo-font';
import { getLocales } from 'expo-localization';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { createPinia, setActivePinia } from 'pinia';
import { useEffect, useState } from 'react';
import { StatusBar, View } from 'react-native';
import { useResolveClassNames } from 'uniwind';
import '../../global.css';
import jetBrainsMonoMedium from '../../assets/fonts/JetBrainsMono-Medium.ttf';
import jetBrainsMono from '../../assets/fonts/JetBrainsMono-Regular.ttf';
import jetBrainsMonoSemiBold from '../../assets/fonts/JetBrainsMono-SemiBold.ttf';
import schibstedBold from '../../assets/fonts/SchibstedGrotesk-Bold.ttf';
import schibstedMedium from '../../assets/fonts/SchibstedGrotesk-Medium.ttf';
import schibstedRegular from '../../assets/fonts/SchibstedGrotesk-Regular.ttf';
import schibstedSemiBold from '../../assets/fonts/SchibstedGrotesk-SemiBold.ttf';
import { pickLocale, setLocale, useLocale } from '../i18n';
import { activityProps } from '../lib/appState';
import { startApp } from '../lib/client';

// The client's stores run unchanged under Hermes (docs/spikes/mobile.md,
// question 4); components read them through `useStore`.
setActivePinia(createPinia());
setLocale(pickLocale(getLocales()[0]?.languageTag));

// Bundled with the app, never loaded from Google; named as WireLayer's
// `font-*` classes expect (nativeFonts of @wirecore/wirelayer-tokens). Mono
// 500 and 600 (boards) have no class: `font-['JetBrainsMono_600SemiBold']`.
const fonts = {
	SchibstedGrotesk_400Regular: schibstedRegular,
	SchibstedGrotesk_500Medium: schibstedMedium,
	SchibstedGrotesk_600SemiBold: schibstedSemiBold,
	SchibstedGrotesk_700Bold: schibstedBold,
	JetBrainsMono_400Regular: jetBrainsMono,
	JetBrainsMono_500Medium: jetBrainsMonoMedium,
	JetBrainsMono_600SemiBold: jetBrainsMonoSemiBold,
};

export default function RootLayout() {
	const [loaded] = useFonts(fonts);
	// The client and the stored connection, before any screen decides.
	const [started, setStarted] = useState(false);
	useEffect(() => void startApp().finally(() => setStarted(true)), []);
	const locale = useLocale();
	const scheme = useColorScheme();
	const theme = useNavTheme(scheme === 'dark');

	useEffect(() => setAppearance({ theme: 'wirecore', mode: 'system' }), []);

	if (!loaded || !started) return null;

	return (
		<LocaleProvider locale={locale}>
			<ThemeProvider value={theme}>
				<StatusBar
					barStyle={
						scheme === 'dark' ? 'light-content' : 'dark-content'
					}
				/>
				{/* Touches and typing count as activity for the auto-lock. */}
				<View className="flex-1" {...activityProps}>
					<Stack screenOptions={{ headerShown: false }} />
				</View>
				<ConfirmDialog />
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
