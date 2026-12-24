import {
	Alert,
	Avatar,
	Button,
	PasswordInput,
	Text,
} from '@wirecore/wirelayer-native';
import { errorCode } from '@wirevault/client/lib/errors';
import { useVaultStore } from '@wirevault/client/stores/vault';
import * as WebBrowser from 'expo-web-browser';
import { Fingerprint } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import {
	Keyboard,
	KeyboardAvoidingView,
	Pressable,
	StatusBar,
	View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Gate } from '../components/Gate';
import { ConnectHero } from '../components/connect/ConnectHero';
import { t, useLocale, type TextKey } from '../i18n';
import {
	biometric,
	notePasswordUnlock,
	refreshBiometric,
	shouldOfferBiometric,
	unlockWithBiometric,
} from '../lib/biometric';
import { connection } from '../lib/connection';
import { useStore } from '../lib/storeBridge';

// After a restart of the phone only the master password, once.
const selectEnabled = (b: typeof biometric) => b.enabled && !b.restarted;
const selectNotice = (b: typeof biometric) => b.notice;

// What a failed master password unlock says.
const failure = (error: unknown): TextKey => {
	const code = errorCode(error) ?? (error as Error | undefined)?.message;
	if (code === 'DECRYPT_FAILED') return 'unlock.wrong';
	if (code === 'KEY_MISMATCH') return 'unlock.mismatch';
	return 'unlock.error';
};

/// M-Entsperren. After the master password, M-Biometrie comes once (if the
/// phone has a fingerprint and it is not on yet).
export default function Unlock() {
	const offer = useRef(false);
	return (
		<Gate
			at="/unlock"
			to={(place) =>
				place === '/vault' && offer.current ? '/biometric' : place
			}
		>
			<UnlockSheet
				onPassword={() => (offer.current = shouldOfferBiometric())}
			/>
		</Gate>
	);
}

/// Also the autofill sheet's unlock (components/autofill/AutofillRoot.tsx).
export function UnlockSheet({ onPassword }: { onPassword: () => void }) {
	useLocale();
	const { bottom } = useSafeAreaInsets();
	const vault = useVaultStore();
	const enabled = useStore(biometric, selectEnabled);
	const notice = useStore(biometric, selectNotice);
	const [password, setPassword] = useState('');
	const [busy, setBusy] = useState<'password' | 'finger' | null>(null);
	const [error, setError] = useState<TextKey | null>(null);
	const host = connection.server ? new URL(connection.server).host : '';
	useEffect(() => void refreshBiometric(), []);
	const name = connection.name || connection.email || '';

	async function withPassword() {
		if (!password || busy) return;
		// The keyboard goes before the vault opens (and before any prompt).
		Keyboard.dismiss();
		setBusy('password');
		setError(null);
		onPassword();
		try {
			await vault.unlock(password);
			void notePasswordUnlock().catch(() => {});
		} catch (failed) {
			const text = failure(failed);
			// A wrong password is typed anew.
			if (text === 'unlock.wrong') setPassword('');
			setError(text);
			setBusy(null);
		}
	}

	async function withFinger() {
		if (busy) return;
		setBusy('finger');
		setError(null);
		try {
			if (!(await unlockWithBiometric(t('unlock.biometric'))))
				setBusy(null);
		} catch {
			setError('unlock.error');
			setBusy(null);
		}
	}

	return (
		<KeyboardAvoidingView
			behavior="padding"
			className="flex-1"
			style={{ backgroundColor: '#0B0E14' }}
		>
			<StatusBar barStyle="light-content" />
			<ConnectHero tagline={false} />
			<View
				className="gap-[18px] rounded-t-3xl bg-bg px-6 pt-[26px]"
				style={{ paddingBottom: 40 + bottom }}
			>
				<Text
					role="heading"
					className="font-sans-semibold text-2xl leading-[29px] tracking-[-0.84px]"
				>
					{t('unlock.title')}
				</Text>
				<View className="flex-row items-center gap-3">
					<Avatar name={name || host} size="lg" />
					<View className="flex-1">
						{!!name && (
							<Text className="font-sans-semibold text-base">
								{name}
							</Text>
						)}
						<Text
							variant="muted"
							className="text-sm leading-[21px]"
						>
							{host}
						</Text>
					</View>
				</View>
				{notice && (
					<Alert status="warn" testID="biometric-notice">
						{t(
							notice === 'changed'
								? 'unlock.changed'
								: 'unlock.biometricFailed'
						)}
					</Alert>
				)}
				{enabled &&
					(busy === 'finger' ? (
						<Button size="lg" block variant="secondary" loading>
							{t('unlock.busy')}
						</Button>
					) : (
						<Button
							size="lg"
							block
							leadingIcon={Fingerprint}
							onPress={() => void withFinger()}
							testID="unlock-biometric"
						>
							{t('unlock.biometric')}
						</Button>
					))}
				<PasswordInput
					size="lg"
					placeholder={t('unlock.password')}
					aria-label={t('unlock.password')}
					autoComplete="current-password"
					value={password}
					onChangeText={(text) => {
						setPassword(text);
						setError(null);
					}}
					onSubmitEditing={() => void withPassword()}
					invalid={!!error}
					testID="master-password"
				/>
				{error && (
					<Alert
						status="danger"
						variant="simple"
						testID="unlock-error"
					>
						{t(error)}
					</Alert>
				)}
				<View className="gap-1">
					<Button
						size="lg"
						block
						variant={enabled ? 'secondary' : 'primary'}
						loading={busy === 'password'}
						disabled={!password}
						onPress={() => void withPassword()}
						testID="unlock"
					>
						{t('unlock.submit')}
					</Button>
					<Pressable
						role="link"
						className="min-h-11 items-center justify-center"
						onPress={() =>
							connection.server &&
							void WebBrowser.openBrowserAsync(
								`${connection.server}/recover`
							)
						}
					>
						<Text variant="muted" className="text-sm">
							{t('unlock.forgot')}
						</Text>
					</Pressable>
				</View>
			</View>
		</KeyboardAvoidingView>
	);
}
