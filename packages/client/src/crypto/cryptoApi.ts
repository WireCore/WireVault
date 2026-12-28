import type {
	AccountSetupJs,
	AttachmentMetaJs,
	BlockKind,
	BreachQuery,
	ChangeTypeTargetJs,
	DataRecordJs,
	ExportPayloadJs,
	GeneratedJs,
	ImportDetectedJs,
	ImportOptionsJs,
	ImportResultJs,
	ItemJs,
	NewKeyPair,
	NewServiceToken,
	PassphraseOptionsJs,
	PasswordOptionsJs,
	RecoveryCodeJs,
	SshExportFormat,
	SshCertificate,
	SshKey,
	TemplateDefJs,
	TemplateJs,
	TotpCodeJs,
	VaultFoldersJs,
	WrapJs,
} from '@wirevault/core-wasm';
import { createWorkerClient } from './workerClient';

type Call = <T>(request: object) => Promise<T>;
/// What the user data key seals; `emergency-pin` with the contact id.
export type UserDataKind = 'folder' | 'item-meta' | 'emergency-pin';

/// Answers one core request `{ type, args }` (see crypto.worker.ts) with its
/// result. The web app's backend is a Web Worker (`createWorkerClient`); a
/// host without workers (an MV3 service worker) can answer the same requests
/// in-process.
export type CryptoBackend = Call;

let createBackend: () => CryptoBackend = () => {
	throw new Error('createClient has not set a crypto backend');
};
let createImportWorker: (() => Worker) | undefined;

/// Sets how the crypto backend starts (on the first call) and, for the
/// import and export files, how an import worker starts.
export function setCryptoBackend(
	backend: () => CryptoBackend,
	importWorker?: () => Worker
) {
	createBackend = backend;
	createImportWorker = importWorker;
}

/// The WASM exports of the account functions as promises. Secret keys stay in
/// the worker; the page only sees handles (`number`).
export function createCryptoApi(call: Call) {
	const run = <T>(type: string, ...args: unknown[]) =>
		call<T>({ type, args });
	return {
		setupAccount: (userId: string, keyId: number, masterPassword: string) =>
			run<AccountSetupJs>('setupAccount', userId, keyId, masterPassword),
		// A new account key for a rotation: unlike `setupAccount`, the open
		// account handle stays alive.
		setupNextAccount: (
			userId: string,
			keyId: number,
			masterPassword: string
		) =>
			run<AccountSetupJs>(
				'setupNextAccount',
				userId,
				keyId,
				masterPassword
			),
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
		// The mobile app's biometric unlock (native backend only; the WASM
		// backend answers `unsupported`): the account key sealed under a device
		// secret of at least 32 bytes, and back.
		sealBiometric: (
			handle: number,
			secret: Uint8Array,
			origin: string,
			userId: string
		) => run<string>('sealBiometric', handle, secret, origin, userId),
		openBiometric: (
			envelope: string,
			secret: Uint8Array,
			origin: string,
			userId: string,
			expectedPublicKey: Uint8Array
		) =>
			run<number>(
				'openBiometric',
				envelope,
				secret,
				origin,
				userId,
				expectedPublicKey
			),
		// A sealed (older) account key: unlike `unlockAccount`, the open
		// account handle stays alive.
		openSealedAccount: (
			userId: string,
			keyId: number,
			kind: string,
			secret: string,
			wrap: WrapJs,
			expectedPublicKey: Uint8Array
		) =>
			run<number>(
				'openSealedAccount',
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
		// Requests of the apps' own workers (their `extras`): the account
		// key's bytes behind a new handle, and back.
		importKey: (key: Uint8Array) => run<number>('importKey', key),
		exportKey: (handle: number) => run<Uint8Array>('exportKey', handle),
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
		// A fresh X25519 pair: the private half stays in the worker.
		newKeyPair: () => run<NewKeyPair>('newKeyPair'),
		wrapMembershipKey: (
			membership: number,
			userPublicKey: Uint8Array,
			userId: string,
			orgId: string,
			keyId: number
		) =>
			run<string>(
				'wrapMembershipKey',
				membership,
				userPublicKey,
				userId,
				orgId,
				keyId
			),
		unwrapMembershipKey: (
			account: number,
			envelope: string,
			userId: string,
			orgId: string,
			keyId: number
		) =>
			run<number>(
				'unwrapMembershipKey',
				account,
				envelope,
				userId,
				orgId,
				keyId
			),
		wrapOrgKey: (
			orgKey: number,
			memberPublicKey: Uint8Array,
			orgId: string,
			keyId: number,
			memberId: string
		) =>
			run<string>(
				'wrapOrgKey',
				orgKey,
				memberPublicKey,
				orgId,
				keyId,
				memberId
			),
		unwrapOrgKey: (
			membership: number,
			envelope: string,
			orgId: string,
			keyId: number,
			memberId: string
		) =>
			run<number>(
				'unwrapOrgKey',
				membership,
				envelope,
				orgId,
				keyId,
				memberId
			),
		// `granteeType` 'member' (granteeId: member id) or 'org' (the org id).
		wrapTeamKey: (
			teamKey: number,
			recipientPublic: Uint8Array,
			teamId: string,
			keyId: number,
			granteeType: 'member' | 'org',
			granteeId: string
		) =>
			run<string>(
				'wrapTeamKey',
				teamKey,
				recipientPublic,
				teamId,
				keyId,
				granteeType,
				granteeId
			),
		// The membership key wrapped to the org public key (account recovery).
		wrapMembershipRecovery: (
			membership: number,
			orgPublic: Uint8Array,
			orgId: string,
			orgKeyId: number,
			memberId: string,
			membershipKeyId: number
		) =>
			run<string>(
				'wrapMembershipRecovery',
				membership,
				orgPublic,
				orgId,
				orgKeyId,
				memberId,
				membershipKeyId
			),
		// The membership key from its recovery wrap, opened with the org key.
		unwrapMembershipRecovery: (
			orgKey: number,
			envelope: string,
			orgId: string,
			orgKeyId: number,
			memberId: string,
			membershipKeyId: number
		) =>
			run<number>(
				'unwrapMembershipRecovery',
				orgKey,
				envelope,
				orgId,
				orgKeyId,
				memberId,
				membershipKeyId
			),
		// A user data key sealed under a key from the account private key
		// (`account`), so only its holder makes a wrap that opens.
		wrapUserDataKey: (
			dataKey: number,
			account: number,
			userId: string,
			keyId: number
		) => run<string>('wrapUserDataKey', dataKey, account, userId, keyId),
		unwrapUserDataKey: (
			account: number,
			envelope: string,
			userId: string,
			keyId: number
		) => run<number>('unwrapUserDataKey', account, envelope, userId, keyId),
		unwrapTeamKey: (
			recipient: number,
			envelope: string,
			teamId: string,
			keyId: number,
			granteeType: 'member' | 'org',
			granteeId: string
		) =>
			run<number>(
				'unwrapTeamKey',
				recipient,
				envelope,
				teamId,
				keyId,
				granteeType,
				granteeId
			),
		// Automation service accounts: a fresh token (`tokenId` a UUID) for
		// the account key, the key opened from a token, and its org wrap.
		newServiceToken: (account: number, tokenId: string) =>
			run<NewServiceToken>('newServiceToken', account, tokenId),
		openServiceToken: (token: string, wrappedKey: string) =>
			run<number>('openServiceToken', token, wrappedKey),
		wrapServiceAccountKey: (
			account: number,
			orgPublic: Uint8Array,
			orgId: string,
			orgKeyId: number
		) =>
			run<string>(
				'wrapServiceAccountKey',
				account,
				orgPublic,
				orgId,
				orgKeyId
			),
		unwrapServiceAccountKey: (
			orgKey: number,
			envelope: string,
			orgId: string,
			orgKeyId: number
		) =>
			run<number>(
				'unwrapServiceAccountKey',
				orgKey,
				envelope,
				orgId,
				orgKeyId
			),
		wrapServiceMembershipKey: (
			membership: number,
			accountPublic: Uint8Array,
			orgId: string,
			keyId: number
		) =>
			run<string>(
				'wrapServiceMembershipKey',
				membership,
				accountPublic,
				orgId,
				keyId
			),
		fingerprint: (publicKey: Uint8Array) =>
			run<string>('fingerprint', publicKey),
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
		// The new vault key of a rotation sealed under the old one, and back.
		sealVaultKeyLink: (
			oldVaultKey: number,
			newVaultKey: number,
			vaultId: string,
			fromVersion: number,
			toVersion: number
		) =>
			run<string>(
				'sealVaultKeyLink',
				oldVaultKey,
				newVaultKey,
				vaultId,
				fromVersion,
				toVersion
			),
		openVaultKeyLink: (
			oldVaultKey: number,
			envelope: string,
			vaultId: string,
			fromVersion: number,
			toVersion: number
		) =>
			run<number>(
				'openVaultKeyLink',
				oldVaultKey,
				envelope,
				vaultId,
				fromVersion,
				toVersion
			),
		// Re-encrypts an item blob from the old to the new item key inside the
		// worker: the plaintext never reaches the page.
		resealItemBlob: (
			oldItemKey: number,
			newItemKey: number,
			envelope: string,
			itemId: string,
			oldVersion: number,
			newVersion: number,
			schemaVersion: number
		) =>
			run<string>(
				'resealItemBlob',
				oldItemKey,
				newItemKey,
				envelope,
				itemId,
				oldVersion,
				newVersion,
				schemaVersion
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
		// The org assignment of an item (`ItemOrgMeta`), under its item key.
		sealItemOrgMeta: (
			itemKey: number,
			itemId: string,
			itemKeyVersion: number,
			value: unknown
		) =>
			run<string>(
				'sealItemOrgMeta',
				itemKey,
				itemId,
				itemKeyVersion,
				value
			),
		openItemOrgMeta: (
			itemKey: number,
			envelope: string,
			itemId: string,
			itemKeyVersion: number
		) =>
			run<unknown>(
				'openItemOrgMeta',
				itemKey,
				envelope,
				itemId,
				itemKeyVersion
			),
		// Re-encrypts an org meta from the old to the new item key inside the
		// worker (rotation): the plaintext never reaches the page.
		resealItemOrgMeta: (
			oldItemKey: number,
			newItemKey: number,
			envelope: string,
			itemId: string,
			oldVersion: number,
			newVersion: number
		) =>
			run<string>(
				'resealItemOrgMeta',
				oldItemKey,
				newItemKey,
				envelope,
				itemId,
				oldVersion,
				newVersion
			),
		// Data vault records are sealed like items (item key, item blob AAD).
		sealDataRecord: (
			itemKey: number,
			itemId: string,
			itemKeyVersion: number,
			record: DataRecordJs
		) =>
			run<string>(
				'sealDataRecord',
				itemKey,
				itemId,
				itemKeyVersion,
				record
			),
		openDataRecord: (
			itemKey: number,
			envelope: string,
			itemId: string,
			itemKeyVersion: number,
			schemaVersion: number
		) =>
			run<DataRecordJs>(
				'openDataRecord',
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
		sealVaultIcon: (
			vaultKey: number,
			vaultId: string,
			version: number,
			icon: string
		) => run<string>('sealVaultIcon', vaultKey, vaultId, version, icon),
		openVaultIcon: (
			vaultKey: number,
			vaultId: string,
			version: number,
			envelope: string
		) => run<string>('openVaultIcon', vaultKey, vaultId, version, envelope),
		sealVaultFolders: (
			vaultKey: number,
			vaultId: string,
			version: number,
			tree: VaultFoldersJs
		) => run<string>('sealVaultFolders', vaultKey, vaultId, version, tree),
		openVaultFolders: (
			vaultKey: number,
			vaultId: string,
			version: number,
			envelope: string
		) =>
			run<VaultFoldersJs>(
				'openVaultFolders',
				vaultKey,
				vaultId,
				version,
				envelope
			),
		// Re-encrypts a folder tree from the old to the new vault key inside
		// the worker (rotation), without reading it.
		resealVaultFolders: (
			oldVaultKey: number,
			newVaultKey: number,
			envelope: string,
			vaultId: string,
			oldVersion: number,
			newVersion: number
		) =>
			run<string>(
				'resealVaultFolders',
				oldVaultKey,
				newVaultKey,
				envelope,
				vaultId,
				oldVersion,
				newVersion
			),
		deriveUserDataKey: (account: number) =>
			run<number>('deriveUserDataKey', account),
		sealUserData: (
			dataKey: number,
			kind: UserDataKind,
			userId: string,
			id: string,
			value: unknown
		) => run<string>('sealUserData', dataKey, kind, userId, id, value),
		openUserData: (
			dataKey: number,
			kind: UserDataKind,
			userId: string,
			id: string,
			envelope: string
		) => run<unknown>('openUserData', dataKey, kind, userId, id, envelope),
		// Attachments: the metadata (file key, name, size, type) under the
		// item key; opening puts the file key behind a new handle.
		sealAttachmentMeta: (
			itemKey: number,
			fileKey: number,
			itemId: string,
			attachmentId: string,
			name: string,
			size: number,
			mime: string
		) =>
			run<string>(
				'sealAttachmentMeta',
				itemKey,
				fileKey,
				itemId,
				attachmentId,
				name,
				size,
				mime
			),
		openAttachmentMeta: (
			itemKey: number,
			envelope: string,
			itemId: string,
			attachmentId: string
		) =>
			run<AttachmentMetaJs>(
				'openAttachmentMeta',
				itemKey,
				envelope,
				itemId,
				attachmentId
			),
		/// The item key wrapped from `sender` (the own membership key in an
		/// org, the account key otherwise) to `recipientPublic`.
		wrapItemGrant: (
			itemKey: number,
			sender: number,
			recipientPublic: Uint8Array,
			itemId: string,
			version: number
		) =>
			run<string>(
				'wrapItemGrant',
				itemKey,
				sender,
				recipientPublic,
				itemId,
				version
			),
		/// Opens only with the public key of the sender who made it.
		unwrapItemGrant: (
			recipient: number,
			envelope: string,
			senderPublic: Uint8Array,
			itemId: string,
			version: number
		) =>
			run<number>(
				'unwrapItemGrant',
				recipient,
				envelope,
				senderPublic,
				itemId,
				version
			),
		/// Emergency access: a vault key (`view`) or the account private key
		/// (`takeover`), wrapped from the owner's account key to the trusted
		/// person's account key; it opens only with the owner's public key.
		wrapEmergencyVaultKey: (
			vaultKey: number,
			owner: number,
			trusteePublic: Uint8Array,
			contactId: string,
			vaultId: string,
			version: number
		) =>
			run<string>(
				'wrapEmergencyVaultKey',
				vaultKey,
				owner,
				trusteePublic,
				contactId,
				vaultId,
				version
			),
		unwrapEmergencyVaultKey: (
			trustee: number,
			envelope: string,
			ownerPublic: Uint8Array,
			contactId: string,
			vaultId: string,
			version: number
		) =>
			run<number>(
				'unwrapEmergencyVaultKey',
				trustee,
				envelope,
				ownerPublic,
				contactId,
				vaultId,
				version
			),
		wrapEmergencyAccountKey: (
			account: number,
			trusteePublic: Uint8Array,
			contactId: string,
			accountKeyId: number
		) =>
			run<string>(
				'wrapEmergencyAccountKey',
				account,
				trusteePublic,
				contactId,
				accountKeyId
			),
		/// KEY_MISMATCH unless the opened key belongs to `ownerPublic`.
		unwrapEmergencyAccountKey: (
			trustee: number,
			envelope: string,
			ownerPublic: Uint8Array,
			contactId: string,
			accountKeyId: number
		) =>
			run<number>(
				'unwrapEmergencyAccountKey',
				trustee,
				envelope,
				ownerPublic,
				contactId,
				accountKeyId
			),
		resealAttachmentMeta: (
			oldItemKey: number,
			newItemKey: number,
			envelope: string,
			itemId: string,
			attachmentId: string
		) =>
			run<string>(
				'resealAttachmentMeta',
				oldItemKey,
				newItemKey,
				envelope,
				itemId,
				attachmentId
			),
		...fileStreamApi(run),
		// Send: the link key's bytes go into the link; the password key and
		// the content key stay behind handles.
		newSendLinkKey: () => run<Uint8Array>('newSendLinkKey'),
		sendPasswordKey: (
			password: string,
			salt: Uint8Array,
			m: number,
			t: number,
			p: number
		) => run<number>('sendPasswordKey', password, salt, m, t, p),
		sendProof: (linkKey: Uint8Array, passwordKey: number) =>
			run<Uint8Array>('sendProof', linkKey, passwordKey),
		sendKey: (linkKey: Uint8Array, passwordKey?: number) =>
			run<number>('sendKey', linkKey, passwordKey),
		sealSendMeta: (key: number, id: string, plaintext: Uint8Array) =>
			run<string>('sealSendMeta', key, id, plaintext),
		openSendMeta: (key: number, envelope: string, id: string) =>
			run<Uint8Array>('openSendMeta', key, envelope, id),
		// What only the owner reads (a Send's title, a request's label),
		// under the user data key.
		sealSendOwnerMeta: (
			dataKey: number,
			id: string,
			plaintext: Uint8Array
		) => run<string>('sealSendOwnerMeta', dataKey, id, plaintext),
		openSendOwnerMeta: (dataKey: number, envelope: string, id: string) =>
			run<Uint8Array>('openSendOwnerMeta', dataKey, envelope, id),
		// Reverse Send: the request key under the user data key, a
		// submission's content key wrapped to the request's public key.
		sealSendRequestKey: (
			dataKey: number,
			requestKey: number,
			requestId: string
		) => run<string>('sealSendRequestKey', dataKey, requestKey, requestId),
		openSendRequestKey: (
			dataKey: number,
			envelope: string,
			requestId: string
		) => run<number>('openSendRequestKey', dataKey, envelope, requestId),
		wrapSubmissionKey: (
			contentKey: number,
			requestPublic: Uint8Array,
			requestId: string
		) =>
			run<string>(
				'wrapSubmissionKey',
				contentKey,
				requestPublic,
				requestId
			),
		unwrapSubmissionKey: (
			requestKey: number,
			envelope: string,
			requestId: string
		) =>
			run<number>('unwrapSubmissionKey', requestKey, envelope, requestId),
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
		// Data vault records (templates, collections) and custom item types.
		parseDataRecord: (json: string) =>
			run<DataRecordJs>('parseDataRecord', json),
		dataRecordToJson: (record: DataRecordJs) =>
			run<string>('dataRecordToJson', record),
		newItemFromTemplate: (templateId: string, template: TemplateDefJs) =>
			run<ItemJs>('newItemFromTemplate', templateId, template),
		reconcileItem: (item: ItemJs, template: TemplateDefJs) =>
			run<ItemJs>('reconcileItem', item, template),
		changeItemType: (item: ItemJs, target: ChangeTypeTargetJs) =>
			run<ItemJs>('changeItemType', item, target),
		missingRequired: (item: ItemJs, template: TemplateDefJs) =>
			run<string[]>('missingRequired', item, template),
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
		sshCertificate: (
			certificate: string,
			publicKey: string,
			unixSeconds: number
		) =>
			run<SshCertificate>(
				'sshCertificate',
				certificate,
				publicKey,
				unixSeconds
			),
		exportSshKey: (
			privateOpenssh: string,
			format: SshExportFormat,
			passphrase: string | undefined,
			comment: string
		) =>
			run<string>(
				'exportSshKey',
				privateOpenssh,
				format,
				passphrase,
				comment
			),
	};
}
export type CryptoApi = ReturnType<typeof createCryptoApi>;

/// The block reader and writer of a worker (`fileStreams.ts`): a stream is
/// an id until `fileStreamFinish` (which checks its end) or
/// `fileStreamFree`.
function fileStreamApi(
	run: <T>(type: string, ...args: unknown[]) => Promise<T>
) {
	return {
		fileWriterOpen: (key: number, kind: BlockKind, objectId: string) =>
			run<number>('fileWriterOpen', key, kind, objectId),
		fileWriterPush: (id: number, plaintext: Uint8Array, last: boolean) =>
			run<Uint8Array>('fileWriterPush', id, plaintext, last),
		fileReaderOpen: (key: number, kind: BlockKind, objectId: string) =>
			run<number>('fileReaderOpen', key, kind, objectId),
		fileReaderPush: (id: number, sealed: Uint8Array) =>
			run<Uint8Array>('fileReaderPush', id, sealed),
		fileStreamFinish: (id: number) => run<void>('fileStreamFinish', id),
		fileStreamFree: (id: number) => run<void>('fileStreamFree', id),
	};
}
export type FileStreamApi = ReturnType<typeof fileStreamApi>;

/// Import parsing: detection, decryption of protected files (Argon2id can take
/// up to 1 GiB) and conversion; also the export files, which hold every item
/// in plaintext. It runs in a worker of its own that dies after use: wasm
/// memory never shrinks, and this worker holds no key handles.
export function createImportApi(call: Call) {
	const run = <T>(type: string, ...args: unknown[]) =>
		call<T>({ type, args });
	return {
		detectImport: (file: Uint8Array) =>
			run<ImportDetectedJs>('detectImport', file),
		importFile: (file: Uint8Array, options: ImportOptionsJs) =>
			run<ImportResultJs>('importFile', file, options),
		previewCsv: (file: Uint8Array, delimiter: string, rows: number) =>
			run<string[][]>('previewCsv', file, delimiter, rows),
		sealExport: (password: string, payload: ExportPayloadJs) =>
			run<string>('sealExport', password, payload),
		exportCsv: (payload: ExportPayloadJs) =>
			run<string>('exportCsv', payload),
		// A container with attachments: the export key behind a handle of
		// this worker seals (and opens) the attachment streams and the file.
		newExportKey: (password: string) =>
			run<number>('newExportKey', password),
		sealExportWithKey: (key: number, payload: ExportPayloadJs) =>
			run<string>('sealExportWithKey', key, payload),
		openExportKey: (password: string, file: Uint8Array) =>
			run<number>('openExportKey', password, file),
		importExportWithKey: (key: number, file: Uint8Array) =>
			run<ImportResultJs>('importExportWithKey', key, file),
		...fileStreamApi(run),
	};
}
export type ImportApi = ReturnType<typeof createImportApi>;

export function openImportSession() {
	if (!createImportWorker) throw new Error('no import worker configured');
	const worker = createImportWorker();
	return {
		api: createImportApi(createWorkerClient(worker)),
		terminate: () => worker.terminate(),
	};
}

// The worker starts with the first call, not with the import.
let call: Call | undefined;
const api = createCryptoApi((request) => {
	call ??= createBackend();
	return call(request);
});
// Nothing to lock while the worker never ran: do not start it for that.
export const cryptoApi = {
	...api,
	lockAll: () => (call ? api.lockAll() : Promise.resolve()),
};
