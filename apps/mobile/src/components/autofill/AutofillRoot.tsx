import { LocaleProvider, setAppearance } from '@wirecore/wirelayer-native';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { useFonts } from 'expo-font';
import { createPinia, getActivePinia, setActivePinia } from 'pinia';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import '../../../global.css';
import { autofill } from '../../../modules/autofill';
import { useLocale } from '../../i18n';
import { activityProps } from '../../lib/appState';
import { startApp } from '../../lib/client';
import { connection } from '../../lib/connection';
import { fonts } from '../../lib/fonts';
import { appearance, applyLanguage } from '../../lib/preferences';
import { useStore } from '../../lib/storeBridge';
import { UnlockSheet } from '../UnlockSheet';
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
	return (
		<SheetRoot onGone={() => autofill?.cancel()}>
			{() => <FillSheet {...props} />}
		</SheetRoot>
	);
}

/// A sheet over another app on the app's React host (the autofill and
/// passkey activities): fonts, the client, the unlock first; `children`
/// learns whether the vault was unlocked in this sheet. Without a
/// connection `onGone` closes it.
export function SheetRoot({
	onGone,
	children,
}: {
	onGone: () => void;
	children: (unlockedHere: boolean) => ReactNode;
}) {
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
					<Content onGone={onGone}>{children}</Content>
				</View>
			</LocaleProvider>
		</SafeAreaProvider>
	);
}

function Content({
	onGone,
	children,
}: {
	onGone: () => void;
	children: (unlockedHere: boolean) => ReactNode;
}) {
	const state = useStore(connection, selectState);
	const status = useStore(useVaultStore(), selectStatus);
	const connected = state === 'connected';
	const wasLocked = useRef(status !== 'unlocked');
	useEffect(() => {
		if (!connected) onGone();
	}, [connected]);
	if (!connected) return null;
	if (status !== 'unlocked') {
		wasLocked.current = true;
		return <UnlockSheet onPassword={() => {}} />;
	}
	return children(wasLocked.current);
}
