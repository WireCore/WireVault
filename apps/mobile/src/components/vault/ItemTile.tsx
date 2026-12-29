import { Text } from '@wirecore/wirelayer-native';
import { isImageData, itemIcon } from '@wirevault/client/lib/imageData';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import {
	BadgeCheck,
	Boxes,
	CreditCard,
	Database,
	FileBadge,
	FileText,
	IdCard,
	KeyRound,
	Server,
	Terminal,
	Wifi,
	type LucideIcon,
} from 'lucide-react-native';
import { Image, View } from 'react-native';
import { initials } from '../../lib/vaultList';
import { lucideIcon } from '../ui/icons';
import { useColor } from '../ui/useColor';

// A login shows letters of its title (no logos of other sites), the other
// types an icon (M-Tresor); its own picture or icon comes first.
export const ICONS: Record<string, LucideIcon> = {
	note: FileText,
	card: CreditCard,
	identity: IdCard,
	sshKey: Terminal,
	apiCredential: KeyRound,
	server: Server,
	database: Database,
	wifi: Wifi,
	license: BadgeCheck,
	certificate: FileBadge,
	kubeconfig: Boxes,
};

export function ItemTile({
	entry,
	large,
}: {
	entry: DecryptedItem;
	large?: boolean;
}) {
	const color = useColor('text-fg');
	const picture = itemIcon(entry.item);
	const Icon = lucideIcon(picture) ?? ICONS[entry.item.type];
	if (picture && isImageData(picture))
		return (
			<Image
				aria-hidden
				source={{ uri: picture }}
				className={
					large ? 'size-14 rounded-xl' : 'size-10 rounded-[10px]'
				}
			/>
		);
	return (
		<View
			aria-hidden
			className={`items-center justify-center bg-line ${large ? 'size-14 rounded-xl' : 'size-10 rounded-[10px]'}`}
		>
			{Icon ? (
				<Icon size={large ? 26 : 19} color={color} />
			) : (
				<Text
					className={`font-sans-semibold ${large ? 'text-[21px]' : 'text-[15px]'}`}
				>
					{initials(entry.item.title)}
				</Text>
			)}
		</View>
	);
}
