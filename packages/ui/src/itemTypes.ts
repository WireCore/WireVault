import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { FieldJs, SectionJs } from '@wirevault/core-wasm';
import { useDataStore } from '@wirevault/client/stores/data';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';

export const BUILTIN_TYPES = [
	'login',
	'note',
	'card',
	'identity',
	'sshKey',
	'apiCredential',
	'server',
	'database',
	'wifi',
	'license',
	'certificate',
	'kubeconfig',
];

/// The types an item in vault `vaultId` can take: the built-in ones, the
/// own templates, then those of the vault's org (named with the org, so one
/// of the same name as an own template is told apart).
export function useTypeChoices() {
	const { t } = useI18n();
	const data = useDataStore();
	const items = useItemsStore();
	const orgs = useOrgsStore();
	return (vaultId?: string) => {
		const orgId = items.vaults.find((v) => v.id === vaultId)?.orgId;
		const org = orgs.orgs.find((o) => o.id === orgId)?.name;
		return [
			...BUILTIN_TYPES.map((value) => ({
				value,
				label: t(`templates.${value}.name`),
			})),
			...data
				.templates({ kind: 'user' })
				.map((e) => ({ value: `t:${e.id}`, label: e.def.name })),
			...(orgId ? data.templates({ kind: 'org', orgId }) : []).map(
				(e) => ({
					value: `t:${e.id}`,
					label: org ? `${e.def.name} (${org})` : e.def.name,
				})
			),
		];
	};
}

/// Names of an item's type, sections and fields: a readable template first,
/// then the item's own label, then the translation of a built-in type.
export function useTypeLabels(type: () => string, vaultId: () => string) {
	const i18n = useI18n();
	const { t } = i18n;
	const data = useDataStore();
	const template = computed(() => data.templateFor(type(), vaultId()));
	const builtin = () => !type().startsWith('t:');
	const translated = (key: string, fallback: string) =>
		builtin() && i18n.te(key) ? t(key) : fallback;
	const sectionOf = (id: string) =>
		template.value?.sections.find((s) => s.id === id);
	const fieldOf = (id: string) =>
		template.value?.sections
			.flatMap((s) => s.fields)
			.find((f) => f.id === id);

	return {
		template,
		/// A section or field the readable template defines.
		fromTemplate: (id: string) => !!(sectionOf(id) ?? fieldOf(id)),
		fieldLabel: (f: FieldJs) =>
			fieldOf(f.id)?.label ??
			f.label ??
			(f.type === 'passkey'
				? t('vault.passkey')
				: translated(`templates.${type()}.fields.${f.id}`, f.id)),
		sectionLabel: (s: SectionJs) =>
			sectionOf(s.id)?.label ??
			s.label ??
			(i18n.te(`templates.sections.${s.id}`)
				? t(`templates.sections.${s.id}`)
				: ''),
		typeName: computed(
			() =>
				template.value?.name ??
				(builtin()
					? translated(`templates.${type()}.name`, type())
					: t('types.unknown'))
		),
	};
}

/// A JSON round trip: plain objects the worker can receive (store and
/// editor state is reactive), and no `undefined` values wasm reads as null.
export const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
