import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
	modules: ['@wxt-dev/module-vue'],
	manifest: {
		name: 'WireVault',
		description: 'Zero-knowledge password manager.',
		version: '0.0.0',
		permissions: ['storage'],
		// shortcut: all sites, only for the passkey spike; narrow in phase 3
		host_permissions: ['<all_urls>'],
		action: { default_title: 'WireVault' },
	},
	vite: () => ({ plugins: [tailwindcss()] }),
});
