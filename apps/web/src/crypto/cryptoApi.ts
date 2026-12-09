import type {
	AccountSetupJs,
	BreachQuery,
	RecoveryCodeJs,
	WrapJs,
} from '@wirevault/core-wasm';
import { createWorkerClient } from './workerClient';

type Call = <T>(request: object) => Promise<T>;

/// The WASM exports of the account functions as promises. Secret keys stay in
/// the worker; the page only sees handles (`number`).
export function createCryptoApi(call: Call) {
	const run = <T>(type: string, ...args: unknown[]) =>
		call<T>({ type, args });
	return {
		setupAccount: (userId: string, keyId: number, masterPassword: string) =>
			run<AccountSetupJs>('setupAccount', userId, keyId, masterPassword),
		unlockAccount: (
			userId: string,
			keyId: number,
			kind: string,
			secret: string,
			wrap: WrapJs,
			expectedPublicKey: Uint8Array
		) =>
			run<number>(
				'unlockAccount',
				userId,
				keyId,
				kind,
				secret,
				wrap,
				expectedPublicKey
			),
		rewrapPassword: (
			handle: number,
			userId: string,
			keyId: number,
			newPassword: string
		) => run<WrapJs>('rewrapPassword', handle, userId, keyId, newPassword),
		newRecoveryCodes: (handle: number, userId: string, keyId: number) =>
			run<RecoveryCodeJs[]>('newRecoveryCodes', handle, userId, keyId),
		releaseKey: (handle: number) => run<void>('releaseKey', handle),
		lockAll: () => run<void>('lockAll'),
		breachQuery: (password: string) =>
			run<BreachQuery>('breachQuery', password),
		breachCount: (body: string, suffix: string) =>
			run<number>('breachCount', body, suffix),
	};
}

// The worker starts with the first call, not with the import.
let call: Call | undefined;
const api = createCryptoApi((request) => {
	call ??= createWorkerClient(
		new Worker(new URL('./crypto.worker.ts', import.meta.url), {
			type: 'module',
		})
	);
	return call(request);
});
// Nothing to lock while the worker never ran: do not start it for that.
export const cryptoApi = {
	...api,
	lockAll: () => (call ? api.lockAll() : Promise.resolve()),
};
