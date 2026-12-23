import type { de } from './de';

export const en: Record<keyof typeof de, string> = {
	'nav.label': 'Main navigation',
	'nav.vault': 'Vault',
	'nav.codes': 'Codes',
	'nav.generator': 'Generator',
	'nav.security': 'Security',
	'nav.more': 'More',
	'connect.tagline': 'Encrypted before it\nleaves your device.',
	'connect.title': 'Connect to your server',
	'connect.text': 'You sign in in the browser and confirm this app there.',
	'connect.server': 'Server address',
	'connect.browser': 'Connect in the browser',
	'connect.qr': 'Scan the QR code from the web app',
};
