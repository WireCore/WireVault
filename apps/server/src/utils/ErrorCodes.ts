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
}
