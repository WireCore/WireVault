import { Stack } from 'expo-router';
import { Gate } from '../../components/Gate';
import { useProtectedScreen } from '../../lib/screen';

/// The unlocked part of the app: only while the vault is unlocked (a lock,
/// an ended session or a restart sends it back, and its screens unmount),
/// and rendered only once screenshots are blocked (FLAG_SECURE), so its
/// first frame is already protected; nothing if that failed.
export default function UnlockedLayout() {
	const protection = useProtectedScreen();
	return (
		<Gate at="/vault">
			{protection === 'on' && (
				<Stack screenOptions={{ headerShown: false }} />
			)}
		</Gate>
	);
}
