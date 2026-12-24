import {
	ConfirmDialog,
	LocaleProvider,
	setAppearance,
	useColorScheme,
} from '@wirecore/wirelayer-native';
import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { createPinia, getActivePinia, setActivePinia } from 'pinia';
import { useEffect, useState } from 'react';
import { StatusBar, View } from 'react-native';
import { useResolveClassNames } from 'uniwind';
import '../../global.css';
import { useLocale } from '../i18n';
import { activityProps } from '../lib/appState';
import { startApp } from '../lib/client';
import { fonts } from '../lib/fonts';
import { appearance, applyLanguage } from '../lib/preferences';

// The client's stores run unchanged under Hermes (docs/spikes/mobile.md,
// question 4); components read them through `useStore`. One Pinia for the
// app and the autofill sheet (components/autofill), whichever starts first.
if (!getActivePinia()) setActivePinia(createPinia());
applyLanguage();

export default function RootLayout() {
	const [loaded] = useFonts(fonts);
	// The client and the stored connection, before any screen decides.
	const [started, setStarted] = useState(false);
	useEffect(() => void startApp().finally(() => setStarted(true)), []);
	const locale = useLocale();
	const scheme = useColorScheme();
	const theme = useNavTheme(scheme === 'dark');

	useEffect(
		() => setAppearance({ theme: 'wirecore', mode: appearance() }),
		[]
	);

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
