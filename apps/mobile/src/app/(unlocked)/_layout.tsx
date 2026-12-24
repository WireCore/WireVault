import { router, Stack } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { autofill } from '../../../modules/autofill';
import { Gate, usePlace } from '../../components/Gate';
import { useProtectedScreen } from '../../lib/screen';

/// The unlocked part of the app: only while the vault is unlocked (a lock,
/// an ended session or a restart sends it back, and its screens unmount),
/// and rendered only once screenshots are blocked (FLAG_SECURE), so its
/// first frame is already protected; nothing if that failed.
export default function UnlockedLayout() {
	const protection = useProtectedScreen();
	const ready = usePlace() === '/vault' && protection === 'on';
	// A login the autofill service handed over (its save dialog, or "Neu
	// anlegen" in the sheet) opens M-Neu once the vault is open, also when
	// the app comes back to the front.
	useEffect(() => {
		if (!ready || !autofill) return;
		const open = () =>
			autofill?.hasSaved() &&
			router.push({
				pathname: '/edit',
				params: { type: 'login', saved: '1' },
			});
		open();
		const sub = AppState.addEventListener(
			'change',
			(state) => state === 'active' && open()
		);
		return () => sub.remove();
	}, [ready]);
	return (
		<Gate at="/vault">
			{protection === 'on' && (
				<Stack screenOptions={{ headerShown: false }} />
			)}
		</Gate>
	);
}
