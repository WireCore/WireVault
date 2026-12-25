import { Button, IconButton, Text } from '@wirecore/wirelayer-native';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import {
	ArrowLeft,
	CameraOff,
	Flashlight,
	Image as ImageIcon,
	Keyboard,
	X,
} from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, StatusBar, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useResolveClassNames } from 'uniwind';
import { t, useLocale } from '../i18n';
import { QrScanner, device } from '../../modules/device';
import { connecting, serverOrigin } from '../lib/connection';
import { withoutLeaveLock } from '../lib/locking';
import { scanned, takeTotp } from '../lib/scanned';

// Dark in both modes, as the board.
const LIGHT = '#F4F4F4';

/// Back to the connect screen with the server address of a QR code from the
/// web app, handed over in memory (never as a route parameter, which a link
/// could set); anything else (no address) is not taken. Opened by the
/// editor: only a TOTP secret, back to the editor.
function take(data: string) {
	if (scanned.wanted) {
		if (!takeTotp(data)) return false;
		router.back();
		return true;
	}
	const server = serverOrigin(data);
	if (!server) return false;
	connecting.scanned = server;
	router.back();
	return true;
}

/// M-QR, and M-Kamera-aus without the camera permission.
export default function Scan() {
	useLocale();
	const [permission, request] = ImagePicker.useCameraPermissions();
	// Asked once on the way in; a refusal shows M-Kamera-aus.
	const asked = useRef(false);
	const [asking, setAsking] = useState(false);
	useEffect(() => {
		if (
			permission?.granted === false &&
			permission.canAskAgain &&
			!asked.current
		) {
			asked.current = true;
			setAsking(true);
			void request().finally(() => setAsking(false));
		}
	}, [permission, request]);
	if (
		!permission ||
		asking ||
		(!permission.granted && permission.canAskAgain && !asked.current)
	)
		return <View className="flex-1 bg-bg" />;
	return permission.granted ? <Camera /> : <Denied />;
}

function Camera() {
	const { top, bottom } = useSafeAreaInsets();
	const [torch, setTorch] = useState(false);
	const done = useRef(false);
	const onCode = (data: string) => {
		if (!done.current) done.current = take(data);
	};
	async function fromPhotos() {
		// The picker covers the app: no leaving (lib/locking).
		const picked = await withoutLeaveLock(() =>
			ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'] })
		);
		const uri = picked.assets?.[0]?.uri;
		if (!uri) return;
		const found = await device.decodeQrImage(uri).catch(() => null);
		if (found) onCode(found);
	}
	return (
		<View className="flex-1" style={{ backgroundColor: '#050505' }}>
			<StatusBar barStyle="light-content" />
			<QrScanner
				style={{ position: 'absolute', inset: 0 }}
				torch={torch}
				onCode={({ nativeEvent }) => onCode(nativeEvent.data)}
			/>
			<View
				className="flex-1 px-3"
				style={{ paddingTop: top + 6, paddingBottom: bottom + 40 }}
			>
				<View className="flex-row items-center gap-1">
					<DarkIcon
						icon={X}
						label={t('scan.close')}
						onPress={() => router.back()}
					/>
					<Text
						role="heading"
						className="flex-1 text-center font-sans-semibold text-[17px]"
						style={{ color: LIGHT }}
					>
						{t('scan.title')}
					</Text>
					<DarkIcon
						icon={Flashlight}
						label={t('scan.torch')}
						pressed={torch}
						onPress={() => setTorch(!torch)}
					/>
				</View>
				<View className="flex-1 items-center justify-center gap-7">
					<View
						className="size-60 rounded-3xl border-2"
						style={{ borderColor: 'rgba(255,255,255,0.8)' }}
					/>
					<Text
						className="max-w-[280px] text-center text-base leading-6"
						style={{ color: LIGHT }}
					>
						{t('scan.hint')}
					</Text>
				</View>
				<View className="flex-row gap-2.5 px-2">
					<DarkButton
						icon={ImageIcon}
						label={t('scan.photos')}
						onPress={() => void fromPhotos()}
					/>
					<DarkButton
						icon={Keyboard}
						label={t('scan.type')}
						onPress={() => router.back()}
					/>
				</View>
			</View>
		</View>
	);
}

function DarkIcon({
	icon: Icon,
	label,
	pressed,
	onPress,
}: {
	icon: typeof X;
	label: string;
	pressed?: boolean;
	onPress: () => void;
}) {
	return (
		<Pressable
			role="button"
			aria-label={label}
			aria-pressed={pressed}
			onPress={onPress}
			className="size-11 items-center justify-center rounded-full"
		>
			<Icon size={22} color={LIGHT} />
		</Pressable>
	);
}

function DarkButton({
	icon: Icon,
	label,
	onPress,
}: {
	icon: typeof X;
	label: string;
	onPress: () => void;
}) {
	return (
		<Pressable
			role="button"
			onPress={onPress}
			className="h-12 flex-1 flex-row items-center justify-center gap-2 rounded-full"
			style={{ backgroundColor: 'rgba(255,255,255,0.16)' }}
		>
			<Icon size={18} color={LIGHT} />
			<Text
				className="font-sans-semibold text-[15px]"
				style={{ color: LIGHT }}
			>
				{label}
			</Text>
		</Pressable>
	);
}

function Denied() {
	const { top, bottom } = useSafeAreaInsets();
	const muted = useResolveClassNames('text-muted').color as string;
	return (
		<View className="flex-1 bg-bg" style={{ paddingBottom: bottom }}>
			<View
				className="flex-row items-center gap-1 pb-1 pl-1 pr-2"
				style={{ paddingTop: top + 6 }}
			>
				<IconButton
					icon={ArrowLeft}
					label={t('scan.back')}
					variant="text"
					size="lg"
					onPress={() => router.back()}
				/>
				<Text
					role="heading"
					className="flex-1 font-sans-semibold text-[17px] tracking-[-0.26px]"
				>
					{t('scan.title')}
				</Text>
			</View>
			<View className="flex-1 items-center justify-center gap-3 px-6 py-10">
				<View className="size-12 items-center justify-center rounded-full bg-bg-2">
					<CameraOff size={22} color={muted} />
				</View>
				<Text className="text-center font-sans-semibold text-base">
					{t('scan.deniedTitle')}
				</Text>
				<Text
					variant="muted"
					className="max-w-[384px] text-center text-sm leading-[21px]"
				>
					{t('scan.deniedText')}
				</Text>
			</View>
			<View className="gap-2 px-6 pb-10 pt-3">
				<Button
					size="lg"
					block
					onPress={() => void Linking.openSettings()}
				>
					{t('scan.settings')}
				</Button>
				<Button
					size="lg"
					block
					variant="secondary"
					onPress={() => router.back()}
				>
					{t('scan.manual')}
				</Button>
			</View>
		</View>
	);
}
