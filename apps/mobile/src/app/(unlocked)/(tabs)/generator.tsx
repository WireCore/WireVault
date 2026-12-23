import {
	Alert,
	Button,
	Field,
	Input,
	SegmentedControl,
	Slider,
	Switch,
	Text,
} from '@wirecore/wirelayer-native';
import type { GeneratedJs } from '@wirevault/core-wasm';
import { Copy, RefreshCw, ShieldCheck } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { CardGroup } from '../../../components/ui/CardGroup';
import { TabHeader } from '../../../components/ui/TabHeader';
import { useColor } from '../../../components/ui/useColor';
import { t, useLocale, type TextKey } from '../../../i18n';
import { copySecret } from '../../../lib/copy';
import {
	CLASSES,
	GENERATOR_DEFAULTS,
	generate,
	isLastClass,
	runs,
	type GeneratorOptions,
} from '../../../lib/generator';

/// M-Generator: the core's password or passphrase with the web app's
/// options; a change makes a new one. Nothing is stored.
export default function GeneratorTab() {
	useLocale();
	const [options, setOptions] = useState(GENERATOR_DEFAULTS);
	const [result, setResult] = useState<GeneratedJs | null>(null);
	const [failed, setFailed] = useState(false);
	const success = useColor('text-success');
	const set = (patch: Partial<GeneratorOptions>) =>
		setOptions((o) => ({ ...o, ...patch }));

	const renew = useCallback(() => {
		let live = true;
		generate(options).then(
			(next) => {
				if (!live) return;
				setResult(next);
				setFailed(false);
			},
			() => {
				if (!live) return;
				setResult(null);
				setFailed(true);
			}
		);
		return () => {
			live = false;
		};
	}, [options]);
	useEffect(renew, [renew]);

	const password = options.mode === 'password';
	return (
		<View className="flex-1 bg-bg">
			<TabHeader title={t('generator.title')} />
			<ScrollView contentContainerClassName="gap-4 px-4 pb-5 pt-2">
				<SegmentedControl
					label={t('generator.title')}
					block
					items={[
						{ value: 'password', label: t('generator.password') },
						{
							value: 'passphrase',
							label: t('generator.passphrase'),
						},
					]}
					value={options.mode}
					onValueChange={(mode) => set({ mode })}
					testID="generator-mode"
				/>
				<View className="gap-2 rounded-xl border border-line bg-bg-2 p-4">
					<Text
						className="font-mono text-2xl leading-[34px]"
						testID="generator-value"
					>
						{runs(result?.value ?? '').map((run, i) => (
							<Text
								key={i}
								className={`font-mono text-2xl ${run.symbol ? 'text-info' : ''}`}
							>
								{run.text}
							</Text>
						))}
					</Text>
					{result && (
						<View className="flex-row items-center gap-1.5">
							<ShieldCheck size={14} color={success} />
							<Text className="text-xs text-success">
								{t('generator.entropy', {
									bits: String(
										Math.round(result.entropyBits)
									),
								})}
							</Text>
						</View>
					)}
				</View>
				{failed && (
					<Alert status="danger" variant="simple">
						{t('generator.invalid')}
					</Alert>
				)}
				{password ? (
					<>
						<Slider
							label={t('generator.length')}
							showValue
							min={4}
							max={128}
							value={[options.length]}
							onValueChange={([length]) => set({ length })}
						/>
						<CardGroup>
							{[...CLASSES, 'avoidAmbiguous' as const].map(
								(key) => (
									<View key={key} className="px-4 py-3">
										<Switch
											checked={options[key]}
											disabled={
												key !== 'avoidAmbiguous' &&
												isLastClass(options, key)
											}
											onCheckedChange={(on) =>
												set({ [key]: on })
											}
											testID={`generator-${key}`}
										>
											{t(`generator.${key}` as TextKey)}
										</Switch>
									</View>
								)
							)}
						</CardGroup>
					</>
				) : (
					<>
						<Slider
							label={t('generator.words')}
							showValue
							min={3}
							max={20}
							value={[options.words]}
							onValueChange={([words]) => set({ words })}
						/>
						<Field label={t('generator.separator')}>
							<Input
								value={options.separator}
								onChangeText={(separator) => set({ separator })}
								maxLength={3}
							/>
						</Field>
						<CardGroup>
							{(['capitalize', 'includeNumber'] as const).map(
								(key) => (
									<View key={key} className="px-4 py-3">
										<Switch
											checked={options[key]}
											onCheckedChange={(on) =>
												set({ [key]: on })
											}
										>
											{t(`generator.${key}`)}
										</Switch>
									</View>
								)
							)}
						</CardGroup>
					</>
				)}
				<View className="flex-row gap-2">
					<Button
						className="flex-1"
						size="lg"
						variant="soft"
						leadingIcon={RefreshCw}
						onPress={() => void renew()}
						testID="generator-again"
					>
						{t('generator.again')}
					</Button>
					<Button
						className="flex-1"
						size="lg"
						leadingIcon={Copy}
						disabled={!result}
						onPress={() => result && copySecret(result.value)}
						testID="generator-copy"
					>
						{t('generator.copy')}
					</Button>
				</View>
			</ScrollView>
		</View>
	);
}
