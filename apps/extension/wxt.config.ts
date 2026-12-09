import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
	modules: ['@wxt-dev/module-vue'],
	manifest: {
		name: 'WireVault',
		description: 'Zero-knowledge password manager.',
		version: '0.0.0',
		permissions: ['storage'],
		// Spike only: the local relying party and the manual-test site, never
		// every website (the spike stores passkeys unencrypted).
		host_permissions: ['http://localhost/*', 'https://webauthn.io/*'],
		// MAIN-world content scripts need Firefox 128+ (MV3).
		browser_specific_settings: {
			gecko: {
				id: 'wirevault@wirecore.net',
				strict_min_version: '128.0',
			},
		},
		action: { default_title: 'WireVault' },
	},
	vite: () => ({ plugins: [tailwindcss()] }),
});
