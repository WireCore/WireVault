import type { VaultInfo } from './stores/items';

/// The roles only show what the server allows: it checks them again. A
/// vault WireCloud suspended is read-only.
export const canWrite = (vaults: VaultInfo[], vaultId: string) => {
	const vault = vaults.find((v) => v.id === vaultId);
	return ['write', 'manage'].includes(vault?.role ?? '') && !vault?.suspended;
};

/// The vault to write to: `preferred` if it allows writing, else the first
/// private one that does, else any.
export const targetVault = (vaults: VaultInfo[], preferred?: string) => {
	const ok = vaults.filter((v) => canWrite(vaults, v.id));
	return (
		ok.find((v) => v.id === preferred) ??
		ok.find((v) => !v.orgId) ??
		ok[0]
	)?.id;
};
