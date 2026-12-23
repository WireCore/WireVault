import { startApp } from '../lib/client';
import { completeConnect } from '../lib/connection';

/// The web app's redirect `wirevault://connect?code&state` finishes the
/// connect, also when it starts the app anew (Android ended it while the
/// browser was open); it never opens a screen of its own. Every other link
/// goes to its route, whose guard decides (`components/Gate.tsx`).
export function redirectSystemPath({
	path,
	initial,
}: {
	path: string;
	initial: boolean;
}) {
	if (!path.startsWith('wirevault://connect?')) return path;
	void startApp()
		.then(() => completeConnect(path))
		.catch(() => {});
	return initial ? '/connect' : null;
}
