import { IconButton } from '@wirecore/wirelayer-native';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import { Check, Copy } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import { copySecret } from '../../lib/copy';

/// Copies `value()` (read on the press, so a TOTP code is the current one);
/// a check mark for two seconds says it worked.
export function CopyButton({
	value,
	label,
	entry,
	testID,
}: {
	value: () => string;
	label: string;
	entry?: DecryptedItem;
	testID?: string;
}) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 2000);
		return () => clearTimeout(timer);
	}, [copied]);
	return (
		<IconButton
			icon={copied ? Check : Copy}
			label={copied ? t('item.copied') : label}
			variant="text"
			size="lg"
			onPress={() => {
				copySecret(value(), entry);
				setCopied(true);
			}}
			testID={testID}
		/>
	);
}
