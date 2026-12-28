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
	sshCertificate,
	itemTemplates,
	lockAll,
	mergeItems,
	missingRequired,
	newItem,
	newItemFromTemplate,
	newKeyPair,
	newRecoveryCodes,
	newSendLinkKey,
	newServiceToken,
	newSymmetricKey,
	openAttachmentMeta,
	openItem,
	openItemKey,
	openDataRecord,
	openItemOrgMeta,
	openSendMeta,
	openSendOwnerMeta,
	openSendRequestKey,
	openServiceToken,
	openUserData,
	openVaultKeyLink,
	openVaultFolders,
	openVaultIcon,
	openVaultName,
	parseDataRecord,
	proveKeyPossession,
	publicKeyOf,
	reconcileItem,
	releaseKey,
	resealAttachmentMeta,
	resealItemBlob,
	resealItemOrgMeta,
	resealVaultFolders,
	rewrapPassword,
	sealAttachmentMeta,
	sealDataRecord,
	sealItem,
	sealItemKey,
	sealItemOrgMeta,
	sealSendMeta,
	sealSendOwnerMeta,
	sealSendRequestKey,
	sealUserData,
	sealVaultKeyLink,
	sealVaultFolders,
	sealVaultIcon,
	sealVaultName,
	sendKey,
	sendPasswordKey,
	sendProof,
	setupAccount,
	totpCode,
	unlockAccount,
	unwrapEmergencyAccountKey,
	unwrapEmergencyVaultKey,
	unwrapItemGrant,
	unwrapMembershipKey,
	unwrapMembershipRecovery,
	unwrapOrgKey,
	unwrapServiceAccountKey,
	unwrapSubmissionKey,
	unwrapTeamKey,
	unwrapUserDataKey,
	unwrapVaultKey,
	validateItem,
	wrapEmergencyAccountKey,
	wrapEmergencyVaultKey,
	wrapItemGrant,
	wrapMembershipKey,
	wrapMembershipRecovery,
	wrapOrgKey,
	wrapServiceAccountKey,
	wrapServiceMembershipKey,
	wrapSubmissionKey,
	wrapTeamKey,
	wrapUserDataKey,
	wrapVaultKey,
	type AccountSetupJs,
} from '@wirevault/core-wasm';
import { fileStreamHandlers, freeStreams } from './fileStreams';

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

export type Handler = (...args: never[]) => unknown;

// What the worker answers; `answerer` gives the in-process backend
// (`inProcess.ts`) the same table.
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
		// The block streams hold copies of file keys: they go too.
		freeStreams();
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
	// Automation service accounts.
	newServiceToken,
	openServiceToken,
	wrapServiceAccountKey,
	unwrapServiceAccountKey,
	wrapServiceMembershipKey,
	fingerprint,
	sealItemKey,
	openItemKey,
	// Item grants (authenticated, from the sharer's key).
	wrapItemGrant,
	unwrapItemGrant,
	// Emergency access (authenticated, from the owner's account key).
	wrapEmergencyVaultKey,
	unwrapEmergencyVaultKey,
	wrapEmergencyAccountKey,
	unwrapEmergencyAccountKey,
	sealVaultKeyLink,
	openVaultKeyLink,
	resealItemBlob,
	sealItem,
	openItem,
	sealItemOrgMeta,
	openItemOrgMeta,
	resealItemOrgMeta,
	resealVaultFolders,
	sealDataRecord,
	openDataRecord,
	sealVaultIcon,
	openVaultIcon,
	sealVaultFolders,
	openVaultFolders,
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
	sshCertificate,
	// Attachments: the metadata under the item key, the file as a block
	// stream (`fileStreams.ts`).
	sealAttachmentMeta,
	openAttachmentMeta,
	resealAttachmentMeta,
	...fileStreamHandlers,
	// Send and Reverse Send (docs/CLIENT.md, Send).
	newSendLinkKey,
	sendPasswordKey,
	sendProof,
	sendKey,
	sealSendMeta,
	openSendMeta,
	sealSendOwnerMeta,
	openSendOwnerMeta,
	sealSendRequestKey,
	openSendRequestKey,
	wrapSubmissionKey,
	unwrapSubmissionKey,
	// Import parsing and the export files run in import.worker.ts.
	exportSshKey,
} as Record<string, Handler>;

/// Answers `type` with `args` from the handler table plus the host's `extra`.
export function answerer(extra: Record<string, Handler> = {}) {
	const table = new Map(Object.entries({ ...handlers, ...extra }));
	return (type: string, args: unknown[]) => {
		const handler = table.get(type);
		if (!handler) throw new Error('unknown request ' + type);
		return handler(...(args as never[]));
	};
}

/// Runs this worker's message loop. The host's worker entry passes the URL of
/// `core_bg.wasm`, which it bundles itself, and any requests of its own.
export function startCryptoWorker(
	wasmUrl: string,
	extra: Record<string, Handler> = {}
) {
	const ready = init(wasmUrl);
	const answer = answerer(extra);

	self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
		const message = event.data;
		const reply = (answer: object) =>
			(self as unknown as Worker).postMessage({
				id: message.id,
				...answer,
			});
		try {
			await ready;
			reply({ result: answer(message.type, message.args) });
		} catch (error) {
			reply({
				error: error instanceof Error ? error.message : String(error),
				// IMPORT_FORMAT carries the failing row.
				row: (error as { row?: unknown })?.row,
			});
		}
	};
}
