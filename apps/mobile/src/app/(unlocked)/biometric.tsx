import { Button } from '@wirecore/wirelayer-native';
import { router } from 'expo-router';
import { Fingerprint, Info } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Hint } from '../../components/ui/Hint';
import { Note } from '../../components/ui/Note';
import { t, useLocale } from '../../i18n';
import { enableBiometric, markBiometricAsked } from '../../lib/biometric';
import { perf } from '../../lib/perf';

/// M-Biometrie, once after a master password unlock.
export default function Biometric() {
	useLocale();
	const [busy, setBusy] = useState(false);
	useEffect(() => perf.mark('offer-open'), []);
	const done = () => {
		perf.mark('offer-close');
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
