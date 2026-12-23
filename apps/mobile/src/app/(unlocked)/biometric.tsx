import { Button } from '@wirecore/wirelayer-native';
import { router } from 'expo-router';
import { Fingerprint, Info } from 'lucide-react-native';
import { useState } from 'react';
import { Hint } from '../../components/ui/Hint';
import { Note } from '../../components/ui/Note';
import { t, useLocale } from '../../i18n';
import { enableBiometric, markBiometricAsked } from '../../lib/biometric';

/// M-Biometrie, once after a master password unlock.
export default function Biometric() {
	useLocale();
	const [busy, setBusy] = useState(false);
	const done = () => {
		markBiometricAsked();
		router.replace('/vault');
	};
	async function enable() {
		setBusy(true);
		try {
			await enableBiometric(t('biometric.enable'));
			done();
		} catch {
			// The prompt was closed: it can be tried again, or skipped.
			setBusy(false);
		}
	}
	return (
		<Hint
			icon={Fingerprint}
			title={t('biometric.title')}
			text={t('biometric.text')}
			actions={
				<>
					<Button
						size="lg"
						block
						loading={busy}
						onPress={() => void enable()}
						testID="biometric-enable"
					>
						{t('biometric.enable')}
					</Button>
					<Button
						size="lg"
						block
						variant="text"
						disabled={busy}
						onPress={done}
						testID="biometric-later"
					>
						{t('biometric.later')}
					</Button>
				</>
			}
		>
			<Note
				icon={Info}
				title={t('biometric.noteTitle')}
				text={t('biometric.noteText')}
			/>
		</Hint>
	);
}
