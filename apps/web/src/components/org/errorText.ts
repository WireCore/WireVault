import { useI18n } from 'vue-i18n';
import { errorCode } from '../../lib/errors';
import { useItemsStore } from '../../stores/items';
import { useErrorText } from '../vault/errorText';

/// Like `useErrorText`, but O-LM (the last manager of a vault) names the
/// vaults, which come in the error body as ids.
export function useOrgErrorText() {
	const { t } = useI18n();
	const errorText = useErrorText();
	const items = useItemsStore();
	return (e: unknown) => {
		const ids = (e as { body?: { vaultIds?: string[] } }).body?.vaultIds;
		if (errorCode(e) !== 'O-LM' || !ids?.length) return errorText(e);
		const names = ids.map(
			(id) => items.vaults.find((v) => v.id === id)?.name ?? id
		);
		return t('orgs.lastManagerVaults', { vaults: names.join(', ') });
	};
}
