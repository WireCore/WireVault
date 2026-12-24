import { useEffect } from 'react';
import { passkeys } from '../../../modules/autofill/passkeys';
import { loadVault, vaultData } from '../../lib/vaultData';
import { SheetRoot } from '../autofill/AutofillRoot';
import { SaveSheet } from './SaveSheet';
import { SignSheet } from './SignSheet';

/// WirevaultPasskeyActivity's launch options: the call, checked there.
export type PasskeyProps = {
	mode: 'unlock' | 'get' | 'create';
	rpId?: string;
	ids?: string[];
	credentialId?: string | null;
	host?: string;
	origin?: string;
	package?: string;
	clientDataHash?: string;
	userId?: string;
	userName?: string;
	userDisplayName?: string;
};

/// The root component `passkey` (index.js) of WirevaultPasskeyActivity, on
/// the app's runtime like the autofill sheet: unlock first if locked, then
/// `get` (M-Passkey), `create` (save a new passkey, the extension's
/// X-Passkey as a sheet) or, for `unlock`, the list back to the system.
export function PasskeyRoot(props: PasskeyProps) {
	return (
		<SheetRoot onGone={() => passkeys?.cancel()}>
			{(unlockedHere) =>
				props.mode === 'get' ? (
					<SignSheet {...props} unlockedHere={unlockedHere} />
				) : props.mode === 'create' ? (
					<SaveSheet {...props} />
				) : (
					<Unlocked />
				)
			}
		</SheetRoot>
	);
}

// The items first: the system's list comes from them.
function Unlocked() {
	useEffect(() => {
		if (vaultData.state === 'done') passkeys?.unlocked();
		else void loadVault().finally(() => passkeys?.unlocked());
	}, []);
	return null;
}
