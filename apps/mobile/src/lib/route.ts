/// Where the app belongs: not connected (or the session ended) → connect;
/// a server that needs a newer app → M-Update until "Nur lesen"; locked →
/// unlock; only an unlocked vault reaches the tabs. A new process always
/// starts locked (the keys live only in the Rust core's memory), so a
/// restart never lands behind the lock.
export type Place = '/connect' | '/update' | '/unlock' | '/vault';

export function placeFor(state: {
	connection: 'disconnected' | 'connected' | 'expired';
	tooOld: boolean;
	readOnly: boolean;
	vault: 'no-keys' | 'locked' | 'unlocked';
}): Place {
	if (state.connection !== 'connected') return '/connect';
	if (state.tooOld && !state.readOnly) return '/update';
	return state.vault === 'unlocked' ? '/vault' : '/unlock';
}
