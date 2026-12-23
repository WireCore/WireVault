import { Button, Field, Input, Text } from '@wirecore/wirelayer-native';
import { ExternalLink, QrCode, Server } from 'lucide-react-native';
import { StatusBar, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ConnectHero } from '../components/connect/ConnectHero';
import { t, useLocale } from '../i18n';

/// M-Verbinden without its logic (Task 6 connects).
export default function Connect() {
	useLocale();
	const { bottom } = useSafeAreaInsets();
	return (
		<View className="flex-1" style={{ backgroundColor: '#0B0E14' }}>
			<StatusBar barStyle="light-content" />
			<ConnectHero />
			<View
				className="gap-[18px] rounded-t-3xl bg-bg px-6 pt-[26px]"
				style={{ paddingBottom: 40 + bottom }}
			>
				<View className="gap-1.5">
					<Text
						role="heading"
						className="font-sans-semibold text-2xl leading-[29px] tracking-[-0.84px]"
					>
						{t('connect.title')}
					</Text>
					<Text
						variant="muted"
						className="text-[15px] leading-[22px]"
					>
						{t('connect.text')}
					</Text>
				</View>
				<Field label={t('connect.server')}>
					<Input
						size="lg"
						leadingIcon={Server}
						keyboardType="url"
						autoCapitalize="none"
						autoCorrect={false}
						testID="server"
					/>
				</Field>
				<View className="gap-2.5">
					<Button size="lg" block leadingIcon={ExternalLink}>
						{t('connect.browser')}
					</Button>
					<Button
						size="lg"
						block
						variant="outline"
						leadingIcon={QrCode}
					>
						{t('connect.qr')}
					</Button>
				</View>
			</View>
		</View>
	);
}
