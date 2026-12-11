import init, {
	breachCount,
	breachQuery,
	changeItemType,
	dataRecordToJson,
	deriveUserDataKey,
	exportSshKey,
	fingerprint,
	generatePassphrase,
	generatePassword,
	generateSshKey,
	importSshKey,
	itemTemplates,
	lockAll,
	mergeItems,
	missingRequired,
	newItem,
	newItemFromTemplate,
	newKeyPair,
	newRecoveryCodes,
	newSymmetricKey,
	openItem,
	openItemKey,
	openDataRecord,
	openItemOrgMeta,
	openUserData,
	openVaultKeyLink,
	openVaultName,
	parseDataRecord,
	proveKeyPossession,
	publicKeyOf,
	reconcileItem,
	releaseKey,
	resealItemBlob,
	resealItemOrgMeta,
	rewrapPassword,
	sealDataRecord,
	sealItem,
	sealItemKey,
	sealItemOrgMeta,
	sealUserData,
	sealVaultKeyLink,
	sealVaultName,
	setupAccount,
	totpCode,
	unlockAccount,
	unwrapMembershipKey,
	unwrapMembershipRecovery,
	unwrapOrgKey,
	unwrapTeamKey,
	unwrapUserDataKey,
	unwrapVaultKey,
	validateItem,
	wrapMembershipKey,
	wrapMembershipRecovery,
	wrapOrgKey,
	wrapTeamKey,
	wrapUserDataKey,
	wrapVaultKey,
	type AccountSetupJs,
} from '@wirevault/core-wasm';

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
	// Not kept: the active key stays open until the rotation to it succeeds.
	setupNextAccount: setupAccount,
	// Not kept: it lives next to the active account handle until released.
	openSealedAccount: unlockAccount,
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
	// Organisations: membership and org keys stay behind handles too.
	newKeyPair,
	wrapMembershipKey,
	unwrapMembershipKey,
	wrapOrgKey,
	unwrapOrgKey,
	wrapTeamKey,
	wrapMembershipRecovery,
	unwrapMembershipRecovery,
	wrapUserDataKey,
	unwrapUserDataKey,
	unwrapTeamKey,
	fingerprint,
	sealItemKey,
	openItemKey,
	sealVaultKeyLink,
	openVaultKeyLink,
	resealItemBlob,
	sealItem,
	openItem,
	sealItemOrgMeta,
	openItemOrgMeta,
	resealItemOrgMeta,
	sealDataRecord,
	openDataRecord,
	sealVaultName,
	openVaultName,
	deriveUserDataKey,
	sealUserData,
	openUserData,
	itemTemplates,
	newItem,
	validateItem,
	mergeItems,
	parseDataRecord,
	dataRecordToJson,
	newItemFromTemplate,
	reconcileItem,
	changeItemType,
	missingRequired,
	totpCode,
	generatePassword,
	generatePassphrase,
	generateSshKey,
	importSshKey,
	// Import parsing and the export files run in import.worker.ts.
	exportSshKey,
} as Record<string, (...args: never[]) => unknown>;

/// Runs this worker's message loop. The host's worker entry passes the URL of
/// `core_bg.wasm`, which it bundles itself.
export function startCryptoWorker(wasmUrl: string) {
	const ready = init(wasmUrl);

	self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
		const message = event.data;
		const reply = (answer: object) =>
			(self as unknown as Worker).postMessage({
				id: message.id,
				...answer,
			});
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
}
