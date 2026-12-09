import init, {
	breachCount,
	breachQuery,
	deriveUserDataKey,
	exportCsv,
	exportSshKey,
	generatePassphrase,
	generatePassword,
	generateSshKey,
	importSshKey,
	itemTemplates,
	lockAll,
	mergeItems,
	newItem,
	newRecoveryCodes,
	newSymmetricKey,
	openItem,
	openItemKey,
	openUserData,
	openVaultName,
	proveKeyPossession,
	publicKeyOf,
	releaseKey,
	rewrapPassword,
	sealItem,
	sealItemKey,
	sealExport,
	sealUserData,
	sealVaultName,
	setupAccount,
	totpCode,
	unlockAccount,
	unwrapVaultKey,
	validateItem,
	wrapVaultKey,
	type AccountSetupJs,
} from '@wirevault/core-wasm';
import wasmUrl from '@wirevault/core-wasm/core_bg.wasm?url';

// Requests carry an `id`; the answer carries it back, with `result` or `error`.
export type WorkerRequest = {
	id: number;
	type: keyof typeof handlers;
	args: unknown[];
};

// At most one account handle is alive: taking a new one frees the old one.
let active: number | undefined;
function keep(handle: number): number {
	if (active !== undefined && active !== handle) releaseKey(active);
	active = handle;
	return handle;
}

const handlers = {
	setupAccount: (...args: Parameters<typeof setupAccount>) => {
		const result: AccountSetupJs = setupAccount(...args);
		keep(result.keyHandle);
		return result;
	},
	unlockAccount: (...args: Parameters<typeof unlockAccount>) =>
		keep(unlockAccount(...args)),
	rewrapPassword,
	newRecoveryCodes,
	releaseKey: (handle: number) => {
		releaseKey(handle);
		if (active === handle) active = undefined;
	},
	lockAll: () => {
		lockAll();
		active = undefined;
	},
	breachQuery,
	breachCount,
	publicKeyOf,
	proveKeyPossession,
	newSymmetricKey,
	wrapVaultKey,
	unwrapVaultKey,
	sealItemKey,
	openItemKey,
	sealItem,
	openItem,
	sealVaultName,
	openVaultName,
	deriveUserDataKey,
	sealUserData,
	openUserData,
	itemTemplates,
	newItem,
	validateItem,
	mergeItems,
	totpCode,
	generatePassword,
	generatePassphrase,
	generateSshKey,
	importSshKey,
	// Sealing needs no key handle; import parsing runs in import.worker.ts.
	sealExport,
	exportCsv,
	exportSshKey,
} as Record<string, (...args: never[]) => unknown>;

const ready = init(wasmUrl);

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
	const message = event.data;
	const reply = (answer: object) =>
		(self as unknown as Worker).postMessage({ id: message.id, ...answer });
	try {
		await ready;
		const handler = Object.hasOwn(handlers, message.type)
			? handlers[message.type]
			: undefined;
		if (!handler) throw new Error('unknown request ' + message.type);
		reply({ result: handler(...(message.args as never[])) });
	} catch (error) {
		reply({
			error: error instanceof Error ? error.message : String(error),
			// IMPORT_FORMAT carries the failing row.
			row: (error as { row?: unknown })?.row,
		});
	}
};
