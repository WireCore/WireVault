import { Button, Text } from '@wirecore/wirelayer-native';
import { router } from 'expo-router';
import { TextCursorInput } from 'lucide-react-native';
import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { autofill } from '../../../modules/autofill';
import { useAutofillOn } from '../../components/autofill/useAutofillOn';
import { useColor } from '../../components/ui/useColor';
import { t, useLocale, type TextKey } from '../../i18n';

const STEPS: TextKey[] = ['autofill.step1', 'autofill.step2', 'autofill.step3'];

/// M-Autofill-an (from "Automatisch ausfüllen" in M-Mehr and
/// M-Einstellungen): "Einstellungen öffnen" opens the system's choice of
/// the autofill service; once WireVault is chosen there, and with "Später",
/// on to M-Tresor (as the board).
export default function AutofillOn() {
	useLocale();
	const { top, bottom } = useSafeAreaInsets();
	const fg = useColor('text-fg');
	const on = useAutofillOn();
	const opened = useRef(false);
	useEffect(() => {
		if (on && opened.current) router.navigate('/vault');
	}, [on]);
	return (
		<View
			className="flex-1 bg-bg px-6"
			style={{ paddingTop: top + 50, paddingBottom: bottom + 40 }}
		>
			<View className="gap-5">
				<View className="size-[72px] items-center justify-center rounded-[20px] bg-line">
					<TextCursorInput size={34} color={fg} />
				</View>
				<View className="gap-2">
					<Text
						role="heading"
						className="font-sans-bold text-[30px] leading-[34px] tracking-[-1.35px]"
					>
						{t('autofill.enableTitle')}
					</Text>
					<Text variant="muted" className="text-base leading-6">
						{t('autofill.enableText')}
					</Text>
				</View>
				<View className="gap-3.5">
					{STEPS.map((step, i) => (
						<View
							key={step}
							className="flex-row items-center gap-3"
						>
							<View
								aria-hidden
								className="size-7 items-center justify-center rounded-full bg-line"
							>
								<Text className="font-sans-semibold text-sm">
									{String(i + 1)}
								</Text>
							</View>
							<Text className="flex-1 text-base leading-[22px]">
								{t(step)}
							</Text>
						</View>
					))}
				</View>
			</View>
			<View className="mt-auto gap-3">
				<Button
					size="lg"
					block
					onPress={() => {
						opened.current = true;
						autofill?.openSettings();
					}}
					testID="autofill-open"
				>
					{t('autofill.open')}
				</Button>
				<Button
					size="lg"
					block
					variant="text"
					onPress={() => router.navigate('/vault')}
					testID="autofill-later"
				>
					{t('autofill.later')}
				</Button>
			</View>
		</View>
	);
}
