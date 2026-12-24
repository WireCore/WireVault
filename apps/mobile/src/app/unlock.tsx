import { useRef } from 'react';
import { Gate } from '../components/Gate';
import { UnlockSheet } from '../components/UnlockSheet';
import { shouldOfferBiometric } from '../lib/biometric';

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
