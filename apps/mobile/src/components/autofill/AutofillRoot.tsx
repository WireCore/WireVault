import { LocaleProvider, setAppearance } from '@wirecore/wirelayer-native';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { useFonts } from 'expo-font';
import { createPinia, getActivePinia, setActivePinia } from 'pinia';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import '../../../global.css';
import { autofill } from '../../../modules/autofill';
import { UnlockSheet } from '../../app/unlock';
import { useLocale } from '../../i18n';
import { activityProps } from '../../lib/appState';
import { startApp } from '../../lib/client';
import { connection } from '../../lib/connection';
import { fonts } from '../../lib/fonts';
import { appearance, applyLanguage } from '../../lib/preferences';
import { useStore } from '../../lib/storeBridge';
import { FillSheet, type SheetProps } from './FillSheet';

// The same Pinia, client and stores as the app (one JS runtime on one React
// host), whichever of the two starts first.
if (!getActivePinia()) setActivePinia(createPinia());
applyLanguage();

const selectState = (c: typeof connection) => c.state;
const selectStatus = (v: ReturnType<typeof useVaultStore>) => v.status;

/// The root component `autofill` of WirevaultAutofillActivity (index.js),
/// with the service's request as its props: an unlocked vault goes straight
/// to M-Autofill, a locked one unlocks first (M-Entsperren); without a
/// connection there is nothing to fill and the sheet closes.
export function AutofillRoot(props: SheetProps) {
	const [loaded] = useFonts(fonts);
	const [started, setStarted] = useState(false);
	useEffect(() => void startApp().finally(() => setStarted(true)), []);
	useEffect(
		() => setAppearance({ theme: 'wirecore', mode: appearance() }),
		[]
	);
	const locale = useLocale();
	if (!loaded || !started) return null;
	return (
		<SafeAreaProvider>
			<LocaleProvider locale={locale}>
				{/* Touches and typing count as activity for the auto-lock. */}
				<View className="flex-1" {...activityProps}>
					<Content {...props} />
				</View>
			</LocaleProvider>
		</SafeAreaProvider>
	);
}

function Content(props: SheetProps) {
	const state = useStore(connection, selectState);
	const status = useStore(useVaultStore(), selectStatus);
	const connected = state === 'connected';
	useEffect(() => {
		if (!connected) autofill?.cancel();
	}, [connected]);
	if (!connected) return null;
	if (status !== 'unlocked') return <UnlockSheet onPassword={() => {}} />;
	return <FillSheet {...props} />;
}
