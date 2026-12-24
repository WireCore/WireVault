import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { autofill } from '../../../modules/autofill';

/// Whether WireVault is the system's autofill service, read again whenever
/// the app comes back (from the system's settings).
export function useAutofillOn() {
	const read = () => autofill?.isEnabled() ?? false;
	const [on, setOn] = useState(read);
	useEffect(() => {
		const sub = AppState.addEventListener(
			'change',
			(state) => state === 'active' && setOn(read())
		);
		return () => sub.remove();
	}, []);
	return on;
}
