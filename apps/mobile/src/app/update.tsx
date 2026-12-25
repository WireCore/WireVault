import { Button, Text } from '@wirecore/wirelayer-native';
import { ExternalLink, Smartphone } from 'lucide-react-native';
import { Linking, View } from 'react-native';
import { Gate } from '../components/Gate';
import { Hint } from '../components/ui/Hint';
import { t, useLocale } from '../i18n';
import { APP_VERSION, compat } from '../lib/compat';

// shortcut: no store listing exists yet, so the project's release page (as
// the desktop app's updates); the store pages once the app is listed there.
const STORE = 'https://github.com/WireCore/WireVault/releases/latest';

/// M-Update: the server needs a newer app. "Nur lesen" goes on to the vault.
export default function Update() {
	useLocale();
	return (
		<Gate at="/update">
			<Hint
				icon={Smartphone}
				title={t('update.title')}
				text={t('update.text')}
				actions={
					<>
						<Button
							size="lg"
							block
							leadingIcon={ExternalLink}
							onPress={() =>
								void Linking.openURL(STORE).catch(() => {})
							}
						>
							{t('update.store')}
						</Button>
						<Button
							size="lg"
							block
							variant="text"
							onPress={() => (compat.readOnly = true)}
							testID="read-only"
						>
							{t('update.readOnly')}
						</Button>
					</>
				}
			>
				<View className="gap-1">
					<Text variant="muted" className="text-sm leading-[21px]">
						{t('update.app', { version: APP_VERSION })}
					</Text>
					<Text variant="muted" className="text-sm leading-[21px]">
						{t('update.server', {
							server: compat.server ?? '',
							min: compat.min ?? '',
						})}
					</Text>
				</View>
			</Hint>
		</Gate>
	);
}
