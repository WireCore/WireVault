import type { FieldJs, ItemJs } from '@wirevault/core-wasm';

/// Lowercase, no diacritics: "Café" and "cafe" meet.
export const fold = (text: string) =>
	text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export const fieldsOf = (item: ItemJs) =>
	item.sections.flatMap((s) => s.fields);
export const str = (field?: FieldJs) =>
	typeof field?.value === 'string' ? field.value : '';
const byId = (item: ItemJs, id: string) =>
	fieldsOf(item).find((f) => f.id === id);

/// The line under the title, per type.
export function subtitle(item: ItemJs): string {
	switch (item.type) {
		case 'login': {
			const user = str(
				fieldsOf(item).find((f) => f.role === 'username') ??
					byId(item, 'username')
			);
			if (user) return user;
			try {
				return new URL(str(byId(item, 'url'))).host;
			} catch {
				return '';
			}
		}
		case 'card': {
			const number = str(byId(item, 'number')).replace(/\s/g, '');
			return number ? `•••• ${number.slice(-4)}` : '';
		}
		case 'identity':
			return [str(byId(item, 'firstName')), str(byId(item, 'lastName'))]
				.filter(Boolean)
				.join(' ');
		case 'sshKey': {
			const key = byId(item, 'key')?.value as
				{ fingerprint?: string } | undefined;
			const print = key?.fingerprint ?? '';
			return print.length > 24 ? `${print.slice(0, 24)}…` : print;
		}
		case 'apiCredential':
			return str(byId(item, 'url'));
		case 'server':
			return str(byId(item, 'host'));
		case 'database':
			return [str(byId(item, 'host')), str(byId(item, 'database'))]
				.filter(Boolean)
				.join(' / ');
		case 'wifi':
			return str(byId(item, 'ssid'));
		case 'license':
			return str(byId(item, 'product'));
		case 'kubeconfig':
			return str(byId(item, 'context'));
		case 'note':
			return str(byId(item, 'notes')).split('\n')[0];
		default:
			return '';
	}
}
