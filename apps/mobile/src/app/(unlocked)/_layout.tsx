import { router, Stack } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { autofill } from '../../../modules/autofill';
import { Gate, usePlace } from '../../components/Gate';
import { accountOf } from '../../lib/connection';
import { draftFor } from '../../lib/editing';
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
	// the app comes back to the front; once each time (M-Neu takes it).
	const opened = useRef(false);
	// An edit whose save met the session's end: its editor again, once the
	// same account is back and unlocked (M-Bearbeiten takes it).
	useEffect(() => {
		const kept = ready ? draftFor(accountOf()) : null;
		if (kept)
			router.push({
				pathname: '/edit',
				params: kept.entry.revision
					? { id: kept.entry.id, restored: '1' }
					: { restored: '1' },
			});
	}, [ready]);
	useEffect(() => {
		if (!ready || !autofill) return;
		const open = () => {
			if (autofill?.hasSaved() && !opened.current) {
				opened.current = true;
				router.push({
					pathname: '/edit',
					params: { type: 'login', saved: '1' },
				});
			}
		};
		open();
		// A new login comes only from another app: away, the next one opens.
		const sub = AppState.addEventListener('change', (state) => {
			if (state === 'background') opened.current = false;
			if (state === 'active') open();
		});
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
