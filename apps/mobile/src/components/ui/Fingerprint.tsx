import { Text } from '@wirecore/wirelayer-native';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { fromB64 } from '@wirevault/client/lib/vaultApi';
import { useEffect, useState } from 'react';

/// The fingerprint of a public key (base64), to compare out of band: in
/// full, wrapped, never cut.
export function Fingerprint({
	publicKey,
	testID = 'fingerprint',
}: {
	publicKey: string;
	testID?: string;
}) {
	const [text, setText] = useState('');
	useEffect(() => {
		let live = true;
		setText('');
		void cryptoApi
			.fingerprint(fromB64(publicKey))
			.then((value) => live && setText(value))
			.catch(() => {});
		return () => {
			live = false;
		};
	}, [publicKey]);
	return (
		<Text
			selectable
			className="font-mono text-[13px] leading-[21px]"
			testID={testID}
		>
			{text || '–'}
		</Text>
	);
}
