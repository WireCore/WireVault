import { useDataStore } from '@wirevault/client/stores/data';
import type { FieldJs, SectionJs } from '@wirevault/core-wasm';
import uiDe from '@wirevault/ui/locales/de.json';
import uiEn from '@wirevault/ui/locales/en.json';
import type { Locale } from '../i18n';

// Names of types, sections and fields: the ones the web app and the
// extension use (packages/ui), so every app names them alike.

type Templates = Record<
	string,
	{ name?: string; fields?: Record<string, string> } | Record<string, string>
>;
const templates: Record<Locale, Templates> = {
	de: uiDe.templates,
	en: uiEn.templates,
};
const unknown = { de: uiDe.types.unknown, en: uiEn.types.unknown };

type Builtin = { name?: string; fields?: Record<string, string> };

/// The names of an item's type and fields: a readable template first (a
/// custom type `t:<id>`), then the field's own label, then the built-in
/// type's translation.
export function typeText(type: string, vaultId: string, locale: Locale) {
	const template = useDataStore().templateFor(type, vaultId);
	const builtin = type.startsWith('t:')
		? undefined
		: (templates[locale][type] as Builtin | undefined);
	const fieldOf = (id: string) =>
		template?.sections.flatMap((s) => s.fields).find((f) => f.id === id);
	return {
		typeName: template?.name ?? builtin?.name ?? unknown[locale],
		fieldLabel: (f: FieldJs) =>
			fieldOf(f.id)?.label ?? f.label ?? builtin?.fields?.[f.id] ?? f.id,
		sectionLabel: (s: SectionJs) =>
			template?.sections.find((x) => x.id === s.id)?.label ??
			s.label ??
			(templates[locale].sections as Record<string, string>)[s.id] ??
			'',
	};
}

/// The name of a built-in type (the search's chips).
export const builtinTypeName = (type: string, locale: Locale) =>
	(templates[locale][type] as Builtin | undefined)?.name ?? type;
