import { useDataStore } from '@wirevault/client/stores/data';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { t, type Locale } from '../i18n';
import { BUILTIN_TYPES, writableVaults } from './editing';
import { builtinTypeName } from './typeText';

export type TypeChoice = {
	type: string;
	name: string;
	// An org's template: a vault of that org it goes to.
	vaultId?: string;
};
export type TypeGroup = { title: string | null; choices: TypeChoice[] };

/// M-Typauswahl: the built-in types, the own templates, then each org's
/// (as the web app's type choice), for vaults this account may write;
/// `vaultId`: only what an item of that vault can take (M-Bearbeiten).
export function typeGroups(locale: Locale, vaultId?: string): TypeGroup[] {
	const data = useDataStore();
	const items = useItemsStore();
	const writable = writableVaults(items.vaults);
	const orgOf = vaultId
		? items.vaults.find((v) => v.id === vaultId)?.orgId
		: undefined;
	const orgIds = [
		...new Set(
			writable
				.map((v) => v.orgId)
				.filter(
					(id): id is string => !!id && (!vaultId || id === orgOf)
				)
		),
	];
	const groups: TypeGroup[] = [
		{
			title: null,
			choices: BUILTIN_TYPES.map((type) => ({
				type,
				name: builtinTypeName(type, locale),
			})),
		},
		{
			title: t('new.ownTemplates'),
			choices: data
				.templates({ kind: 'user' })
				.map((e) => ({ type: `t:${e.id}`, name: e.def.name })),
		},
		...orgIds.map((orgId) => ({
			title: t('new.templatesOf', {
				org:
					useOrgsStore().orgs.find((o) => o.id === orgId)?.name ?? '',
			}),
			choices: data.templates({ kind: 'org', orgId }).map((e) => ({
				type: `t:${e.id}`,
				name: e.def.name,
				vaultId: writable.find((v) => v.orgId === orgId)?.id,
			})),
		})),
	];
	return groups.filter((g) => g.choices.length);
}
