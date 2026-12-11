import { useI18n } from 'vue-i18n';
import { errorCode } from '@wirevault/client/lib/errors';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useTeamsStore } from '@wirevault/client/stores/teams';
import { useErrorText } from '@wirevault/ui/errorText';

/// Like `useErrorText`, but O-LM (the last manager of a vault) names the
/// vaults and T-LK (the last holder of a team key) the teams, which come in
/// the error body as ids.
export function useOrgErrorText() {
	const { t } = useI18n();
	const errorText = useErrorText();
	const items = useItemsStore();
	const orgs = useOrgsStore();
	const teams = useTeamsStore();
	return (e: unknown) => {
		const body = (
			e as { body?: { vaultIds?: string[]; teamIds?: string[] } }
		).body;
		const code = errorCode(e);
		if (code === 'O-LM' && body?.vaultIds?.length) {
			const names = body.vaultIds.map(
				(id) => items.vaults.find((v) => v.id === id)?.name ?? id
			);
			return t('orgs.lastManagerVaults', { vaults: names.join(', ') });
		}
		if (code === 'T-LK' && body?.teamIds?.length) {
			const all = orgs.orgs.flatMap((o) => teams.teams(o.id));
			const names = body.teamIds.map(
				(id) => all.find((x) => x.id === id)?.name ?? id
			);
			return t('teams.lastKeyHolder', { teams: names.join(', ') });
		}
		return errorText(e);
	};
}
