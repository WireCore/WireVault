import { Alert, Button, Field, Input, Text } from '@wirecore/wirelayer-native';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { ExternalLink, Info, QrCode, Server } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, StatusBar, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Gate } from '../components/Gate';
import { PendingSheet } from '../components/PendingSheet';
import { ConnectHero } from '../components/connect/ConnectHero';
import { Note } from '../components/ui/Note';
import { t, useLocale, type TextKey } from '../i18n';
import { checkCompat, serverTooOld } from '../lib/compat';
import {
	completeConnect,
	connectError,
	connecting,
	connection,
	describeServer,
	resolveSwitch,
	serverOrigin,
	startConnect,
	type ConnectError,
} from '../lib/connection';
import { useStore } from '../lib/storeBridge';

const TEXT: Record<ConnectError, TextKey> = {
	address: 'connect.address',
	unreachable: 'connect.unreachable',
	server: 'connect.serverOld',
	timeout: 'connect.timeout',
	failed: 'connect.failed',
	browser: 'connect.browserFailed',
};
// Errors of the address itself: under the field (M-Verbinden-Fehler).
const FIELD = new Set<ConnectError>(['address', 'unreachable', 'server']);

const selectBusy = (c: typeof connecting) => c.busy;
const selectError = (c: typeof connecting) => c.error;
const selectState = (c: typeof connection) => c.state;
const selectScanned = (c: typeof connecting) => c.scanned;
const selectSwitching = (c: typeof connecting) => c.switching;

/// Checks the address, opens the web app's connect page in the browser
/// (`/connect-mobile`, PKCE) and finishes with its redirect.
async function connect(input: string) {
	Object.assign(connecting, { busy: true, error: null });
	try {
		const server = serverOrigin(input);
		if (!server) throw new Error('address');
		const instance = await describeServer(server);
		// No `/connect-mobile` there: the browser would only show the web app.
		if (serverTooOld(instance)) throw new Error('server');
		checkCompat(instance);
		const url = await startConnect(server);
		const result = await WebBrowser.openAuthSessionAsync(
			url,
			'wirevault://connect'
		).catch(() => {
			throw new Error('browser');
		});
		// Closed without a redirect: nothing to say. A redirect that also
		// arrives as a deep link is finished only once.
		if (result.type === 'success') await completeConnect(result.url);
	} catch (error) {
		connecting.error = connectError(error);
	} finally {
		connecting.busy = false;
	}
}

/// M-Verbinden and M-Verbinden-Fehler.
export default function Connect() {
	useLocale();
	const { bottom } = useSafeAreaInsets();
	const busy = useStore(connecting, selectBusy);
	const error = useStore(connecting, selectError);
	const expired = useStore(connection, selectState) === 'expired';
	const [input, setInput] = useState(connection.server ?? '');
	// The address from the QR code (scan.tsx), shown in the field: nothing
	// connects before the user taps the button.
	const scanned = useStore(connecting, selectScanned);
	useEffect(() => {
		if (scanned) {
			setInput(scanned);
			Object.assign(connecting, { scanned: null, error: null });
		}
	}, [scanned]);
	const switching = useStore(connecting, selectSwitching);

	return (
		<Gate at="/connect">
			<KeyboardAvoidingView
				behavior="padding"
				className="flex-1"
				style={{ backgroundColor: '#0B0E14' }}
			>
				<StatusBar barStyle="light-content" />
				<ConnectHero tagline={!error} />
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
						{!error && (
							<Text
								variant="muted"
								className="text-[15px] leading-[22px]"
							>
								{expired && connection.server
									? t('connect.expired', {
											server: new URL(connection.server)
												.host,
										})
									: t('connect.text')}
							</Text>
						)}
					</View>
					<Field
						label={t('connect.server')}
						error={
							error && FIELD.has(error)
								? t(TEXT[error])
								: undefined
						}
					>
						<Input
							size="lg"
							leadingIcon={Server}
							keyboardType="url"
							autoCapitalize="none"
							autoCorrect={false}
							value={input}
							onChangeText={setInput}
							onSubmitEditing={() => void connect(input)}
							testID="server"
						/>
					</Field>
					{error === 'unreachable' && (
						<Note
							icon={Info}
							title={t('connect.checkTitle')}
							text={t('connect.checkText')}
						/>
					)}
					{error && !FIELD.has(error) && (
						<Alert status="danger" testID="connect-error">
							{t(TEXT[error])}
						</Alert>
					)}
					<View className="gap-2.5">
						<Button
							size="lg"
							block
							leadingIcon={error ? undefined : ExternalLink}
							loading={busy}
							onPress={() => void connect(input)}
							testID="connect"
						>
							{t(error ? 'connect.retry' : 'connect.browser')}
						</Button>
						<Button
							size="lg"
							block
							variant="outline"
							leadingIcon={QrCode}
							disabled={busy}
							onPress={() => router.push('/scan')}
							testID="scan"
						>
							{t('connect.qr')}
						</Button>
					</View>
				</View>
				<PendingSheet
					entries={switching}
					onStay={() => void resolveSwitch(false)}
					onDiscard={() => void resolveSwitch(true)}
				/>
			</KeyboardAvoidingView>
		</Gate>
	);
}
