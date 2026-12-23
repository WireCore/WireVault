import { apiFetch } from './http';

/// Tells the server that this client is about to hand out an export file (no
/// content): the account owner gets a security mail. Awaited before the file
/// is offered, but never fails the export: a slow or failing report is given
/// up after 5 seconds.
export async function reportExport(): Promise<void> {
	try {
		await apiFetch<void>('/api/v1/audit/export', {
			method: 'POST',
			signal: AbortSignal.timeout(5000),
		});
	} catch {
		// The export goes on; the server's audit log lacks this one.
	}
}

export type SecurityMailSettings = { newDevice: boolean; export: boolean };

export const getSecurityMails = () =>
	apiFetch<SecurityMailSettings>('/api/v1/account/security-mails');

export const setSecurityMails = (settings: Partial<SecurityMailSettings>) =>
	apiFetch<SecurityMailSettings>('/api/v1/account/security-mails', {
		method: 'PUT',
		body: settings,
	});
