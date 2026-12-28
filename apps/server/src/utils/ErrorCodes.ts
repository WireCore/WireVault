export enum ErrorCodes {
	// Routing
	NOT_FOUND = 'NF',
	// Input
	INVALID_PAYLOAD = 'V-IP',
	// Rate limit
	RATE_LIMITED = 'RL',
	// Leak check
	BREACH_UPSTREAM = 'B-UP',
	BREACH_DISABLED = 'B-OFF',
	BREACH_NOT_FOUND = 'B-NF',
	// Sign-in
	AUTH_NOT_AUTHENTICATED = 'A-NA',
	AUTH_NO_ACCESS_TO_RESOURCE = 'A-NATR',
	AUTH_REAUTH_REQUIRED = 'A-RA',
	AUTH_PASSKEY_ONLY = 'A-PK',
	AUTH_ROUTE_DISABLED = 'A-OFF',
	// Second factor
	TWO_FACTOR_REQUIRED = 'A-2FA',
	TWO_FACTOR_SELF = 'A-2FS',
	TWO_FACTOR_LAST = 'A-2FL',
	// Account keys
	KEY_NOT_FOUND = 'K-NF',
	KEY_EXISTS = 'K-EX',
	KEY_PROOF_REQUIRED = 'K-PR',
	KEY_PROOF_FAILED = 'K-PF',
	KEY_VERSION = 'K-VER',
	KEY_PENDING = 'K-PEND',
	KEY_SEALED = 'K-SEAL',
	KEY_SET = 'K-SET',
	// Registration
	REGISTRATION_BUSY = 'R-BUSY',
	INVITE_REQUIRED = 'I-RQ',
	INVITE_INVALID = 'I-IV',
	INVITE_EMAIL_MISMATCH = 'I-EM',
	// Vaults, items, folders
	VAULT_NOT_FOUND = 'VA-NF',
	VAULT_NOT_EMPTY = 'VA-NE',
	VAULT_EXISTS = 'VA-EX',
	ITEM_NOT_FOUND = 'IT-NF',
	ITEM_EXISTS = 'IT-EX',
	ITEM_NOT_TRASHED = 'IT-TR',
	ITEM_EXPORT_BLOCKED = 'IT-EXP',
	ITEM_TRASHED = 'IT-DEL',
	FOLDER_NOT_FOUND = 'F-NF',
	// Data vaults (templates, collections)
	DATA_VAULT_EXISTS = 'DV-EX',
	DATA_VAULT_OP = 'DV-OP',
	DATA_VAULT_ROLE = 'DV-ROLE',
	// An item of a data vault has no org meta (folder, org collections)
	ITEM_ORG_META_DATA_VAULT = 'IOM-ORG',
	// Revisions
	PRECONDITION_REQUIRED = 'S-PR',
	CONFLICT = 'S-CF',
	// Organisations
	ORG_NOT_FOUND = 'O-NF',
	ORG_NO_KEYS = 'O-NK',
	ORG_KEYS_EXIST = 'O-KE',
	ORG_LAST_MANAGER = 'O-LM',
	ORG_LAST_KEY_HOLDER = 'O-LK',
	ORG_HAS_VAULTS = 'O-VE',
	MEMBER_NO_KEY = 'M-NK',
	MEMBER_KEY_EXISTS = 'M-KE',
	MEMBER_KEY_VERSION = 'M-VER',
	GRANT_EXISTS = 'G-EX',
	GRANT_NOT_FOUND = 'G-NF',
	KEY_REQUEST_NOT_FOUND = 'KR-NF',
	KEY_REQUEST_GONE = 'KR-GONE',
	// Teams
	TEAM_NOT_FOUND = 'T-NF',
	TEAM_EXISTS = 'T-EX',
	TEAM_ALL_MEMBERS = 'T-ALL',
	TEAM_HAS_VAULTS = 'T-VG',
	TEAM_KEY_EXISTS = 'T-KE',
	TEAM_NO_KEY = 'T-NK',
	TEAM_LAST_KEY_HOLDER = 'T-LK',
	TEAM_NOT_ORG_MEMBER = 'T-MEM',
	// Rotation
	ROTATION_SET = 'RO-SET',
	ROTATION_VERSION = 'RO-VER',
	ROTATION_RUNNING = 'RO-RUN',
	ROTATION_INCOMPLETE = 'RO-INC',
	ROTATION_ORDER = 'RO-ORD',
	ROTATION_ATTACHMENTS = 'RO-ATT',
	ROTATION_FOLDERS = 'RO-FOLD',
	// Account recovery
	RECOVERY_OFF = 'RC-OFF',
	RECOVERY_NEEDS_D36 = 'RC-D36',
	RECOVERY_NO_WRAP = 'RC-NW',
	RECOVERY_REQUEST_NOT_FOUND = 'RC-NF',
	RECOVERY_SELF = 'RC-SELF',
	RECOVERY_REQUEST_GONE = 'RC-GONE',
	// Provisioner (service accounts)
	PROVISIONER_EXISTS = 'PV-EX',
	PROVISIONER_NOT_FOUND = 'PV-NF',
	PROVISIONER_TOKEN = 'PV-TOK',
	PROVISIONER_ROUTE = 'PV-SVC',
	PROVISIONER_ROLE = 'PV-ROLE',
	// Automation service accounts
	SERVICE_ACCOUNT_READ_ONLY = 'SA-RO',
	SERVICE_ACCOUNT_TOKEN = 'SA-TOK',
	SERVICE_ACCOUNT_LIMIT = 'SA-LIM',
	SERVICE_ACCOUNT_NOT_FOUND = 'SA-NF',
	// Sessions
	SESSION_NOT_FOUND = 'S-NF',
	SESSION_CURRENT = 'S-CUR',
	// Desktop connect code: unknown, expired, used or wrong verifier
	DESKTOP_CODE = 'DC-CODE',
	// WireCloud mode
	WIRECLOUD_MANAGED = 'WC-MG',
	WIRECLOUD_SUSPENDED = 'WC-SUS',
	WIRECLOUD_LIMIT = 'WC-LIM',
	WIRECLOUD_ENDED = 'WC-END',
	// File store (Send, attachments)
	SEND_SIZE = 'SN-SIZE',
	SEND_QUOTA = 'SN-QUOTA',
	// Send and Reverse Send: unknown, expired, used up, deleted or a wrong
	// proof all look the same
	SEND_GONE = 'SN-GONE',
	SEND_EXISTS = 'SN-EX',
	// Attachments
	ATTACHMENT_NOT_FOUND = 'AT-NF',
	ATTACHMENT_EXISTS = 'AT-EX',
	ATTACHMENT_LIMIT = 'AT-LIM',
	// Item grants: not a recipient the caller may share the item with
	// (unknown, outside the allowed set, a service account or the caller),
	// or the item has as many grants as it may
	ITEM_GRANT_RECIPIENT = 'IG-RCP',
	ITEM_GRANT_LIMIT = 'IG-LIM',
	// Emergency access
	EMERGENCY_NOT_FOUND = 'EM-NF',
	EMERGENCY_LIMIT = 'EM-LIM',
	EMERGENCY_EXISTS = 'EM-EX',
	EMERGENCY_SELF = 'EM-SELF',
	EMERGENCY_STATE = 'EM-STATE',
	EMERGENCY_MAIL = 'EM-MAIL',
	// SIEM webhooks: not an https URL (or with credentials), a port other
	// than 443 or 1024-65535, a host that does not resolve, a private or loopback target, five per scope already
	WEBHOOK_NOT_FOUND = 'WH-NF',
	WEBHOOK_URL = 'WH-URL',
	WEBHOOK_PORT = 'WH-PORT',
	WEBHOOK_DNS = 'WH-DNS',
	WEBHOOK_PRIVATE = 'WH-PRIV',
	WEBHOOK_LIMIT = 'WH-LIM',
}
