import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { totpRemaining, totpWindow } from './totp';

// One clock for every code on screen: a tick per second while any listens.
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
function subscribe(listener: () => void) {
	listeners.add(listener);
	timer ??= setInterval(() => listeners.forEach((l) => l()), 1000);
	return () => {
		listeners.delete(listener);
		if (!listeners.size) {
			clearInterval(timer);
			timer = undefined;
		}
	};
}
const seconds = () => Math.floor(Date.now() / 1000);

/// The current Unix second, renewed every second.
export const useSeconds = () => useSyncExternalStore(subscribe, seconds);

/// The code of a TOTP secret (or otpauth URI) from the core, once per
/// period; `remaining` counts down on the clock in between.
export function useTotp(secret: string) {
	const now = useSeconds();
	const [code, setCode] = useState<{ code: string; period: number } | null>(
		null
	);
	const [invalid, setInvalid] = useState(false);
	const period = code?.period ?? 30;
	const window = totpWindow(now, period);
	useEffect(() => {
		let live = true;
		cryptoApi.totpCode(secret, seconds()).then(
			(next) => {
				if (!live) return;
				setCode({ code: next.code, period: next.period });
				setInvalid(false);
			},
			() => live && setInvalid(true)
		);
		return () => {
			live = false;
		};
	}, [secret, window]);
	return {
		code: code?.code ?? '',
		period,
		remaining: totpRemaining(now, period),
		invalid,
	};
}
