import { startApp } from '../lib/client';
import { completeConnect } from '../lib/connection';
import { readLink } from '../lib/links';

/// The web app's redirect `wirevault://connect?code&state` finishes the
/// connect, also when it starts the app anew (Android ended it while the
/// browser was open); it never opens a screen of its own. Any other link to
/// the connect route loses its parameters (`lib/links.ts`). Every other
/// link goes to its route, whose guard decides (`components/Gate.tsx`).
export function redirectSystemPath({
	path,
	initial,
}: {
	path: string;
	initial: boolean;
}) {
	const link = readLink(path);
	if (link.kind === 'other') return path;
	if (link.kind === 'connect') return '/connect';
	const { code, state } = link;
	void startApp()
		.then(() =>
			completeConnect(
				`wirevault://connect?${new URLSearchParams({ code, state })}`
			)
		)
		.catch(() => {});
	return initial ? '/connect' : null;
}
