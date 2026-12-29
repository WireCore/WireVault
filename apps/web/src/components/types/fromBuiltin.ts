import { useI18n } from 'vue-i18n';
import type { TemplateDefJs } from '@wirevault/core-wasm';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { DEFAULT_ICON } from './templateIcons';

/// The icon a template can carry that is closest to the built-in type's.
const ICONS = new Map([
	['note', 'file-text'],
	['card', 'credit-card'],
	['identity', 'user'],
	['sshKey', 'terminal'],
	['apiCredential', 'cloud'],
	['server', 'server'],
	['database', 'database'],
	['wifi', 'wifi'],
	['license', 'file-text'],
	['certificate', 'lock'],
	['kubeconfig', 'cloud'],
]);

/// A new template with the fields of a built-in type. The ids stay, so an
/// item that changes to it keeps its values.
export function useFromBuiltin() {
	const i18n = useI18n();
	const { t } = i18n;
	const labelOr = (key: string, fallback: string | null) =>
		i18n.te(key) ? t(key) : fallback;
	return async (type: string): Promise<TemplateDefJs> => ({
		kind: 'template',
		name: t('types.copyName', { name: t(`templates.${type}.name`) }),
		icon: ICONS.get(type) ?? DEFAULT_ICON,
		version: 1,
		sections: (await cryptoApi.newItem(type)).sections.map((s) => ({
			id: s.id,
			label: labelOr(`templates.sections.${s.id}`, s.label ?? null),
			fields: s.fields.map((f) => ({
				id: f.id,
				type: f.type,
				label: labelOr(`templates.${type}.fields.${f.id}`, f.id)!,
				role: f.role ?? null,
				required: false,
				default: null,
				options: null,
			})),
		})),
	});
}
