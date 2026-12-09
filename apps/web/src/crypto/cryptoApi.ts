import type {
	AccountSetupJs,
	BreachQuery,
	GeneratedJs,
	ItemJs,
	PassphraseOptionsJs,
	PasswordOptionsJs,
	RecoveryCodeJs,
	SshKey,
	TemplateJs,
	TotpCodeJs,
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
		publicKeyOf: (handle: number) => run<Uint8Array>('publicKeyOf', handle),
		proveKeyPossession: (
			handle: number,
			serverPublicKey: Uint8Array,
			nonce: Uint8Array
		) =>
			run<Uint8Array>(
				'proveKeyPossession',
				handle,
				serverPublicKey,
				nonce
			),
		newSymmetricKey: () => run<number>('newSymmetricKey'),
		wrapVaultKey: (
			vaultKey: number,
			recipientPublic: Uint8Array,
			vaultId: string,
			version: number
		) =>
			run<string>(
				'wrapVaultKey',
				vaultKey,
				recipientPublic,
				vaultId,
				version
			),
		unwrapVaultKey: (
			account: number,
			envelope: string,
			vaultId: string,
			version: number
		) => run<number>('unwrapVaultKey', account, envelope, vaultId, version),
		sealItemKey: (
			vaultKey: number,
			itemKey: number,
			vaultId: string,
			vaultVersion: number
		) =>
			run<string>(
				'sealItemKey',
				vaultKey,
				itemKey,
				vaultId,
				vaultVersion
			),
		openItemKey: (
			vaultKey: number,
			envelope: string,
			vaultId: string,
			vaultVersion: number
		) =>
			run<number>(
				'openItemKey',
				vaultKey,
				envelope,
				vaultId,
				vaultVersion
			),
		sealItem: (
			itemKey: number,
			itemId: string,
			itemKeyVersion: number,
			item: ItemJs
		) => run<string>('sealItem', itemKey, itemId, itemKeyVersion, item),
		openItem: (
			itemKey: number,
			envelope: string,
			itemId: string,
			itemKeyVersion: number,
			schemaVersion: number
		) =>
			run<ItemJs>(
				'openItem',
				itemKey,
				envelope,
				itemId,
				itemKeyVersion,
				schemaVersion
			),
		sealVaultName: (
			vaultKey: number,
			vaultId: string,
			version: number,
			name: string
		) => run<string>('sealVaultName', vaultKey, vaultId, version, name),
		openVaultName: (
			vaultKey: number,
			vaultId: string,
			version: number,
			envelope: string
		) => run<string>('openVaultName', vaultKey, vaultId, version, envelope),
		deriveUserDataKey: (account: number) =>
			run<number>('deriveUserDataKey', account),
		sealUserData: (
			dataKey: number,
			kind: 'folder' | 'item-meta',
			userId: string,
			id: string,
			value: unknown
		) => run<string>('sealUserData', dataKey, kind, userId, id, value),
		openUserData: (
			dataKey: number,
			kind: 'folder' | 'item-meta',
			userId: string,
			id: string,
			envelope: string
		) => run<unknown>('openUserData', dataKey, kind, userId, id, envelope),
		itemTemplates: () => run<TemplateJs[]>('itemTemplates'),
		newItem: (type: string) => run<ItemJs>('newItem', type),
		validateItem: (item: ItemJs) => run<void>('validateItem', item),
		mergeItems: (base: ItemJs, mine: ItemJs, theirs: ItemJs) =>
			run<{ item: ItemJs; conflicts: string[] }>(
				'mergeItems',
				base,
				mine,
				theirs
			),
		totpCode: (input: string, unixSeconds: number) =>
			run<TotpCodeJs>('totpCode', input, unixSeconds),
		generatePassword: (options: PasswordOptionsJs) =>
			run<GeneratedJs>('generatePassword', options),
		generatePassphrase: (options: PassphraseOptionsJs) =>
			run<GeneratedJs>('generatePassphrase', options),
		generateSshKey: (kind: string, comment: string) =>
			run<SshKey>('generateSshKey', kind, comment),
		importSshKey: (data: Uint8Array, passphrase?: string) =>
			run<SshKey>('importSshKey', data, passphrase),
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
