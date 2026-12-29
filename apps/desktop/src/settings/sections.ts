import type { Component } from 'vue';
import ColorModeCard from '@web/components/settings/ColorModeCard.vue';
import AgentSection from './AgentSection.vue';
import AutoLockSection from './AutoLockSection.vue';
import BiometricSection from './BiometricSection.vue';
import ExtensionSection from './ExtensionSection.vue';
import IpcSection from './IpcSection.vue';
import McpSection from './McpSection.vue';
import ServerSection from './ServerSection.vue';
import TraySection from './TraySection.vue';
import UpdateSection from './UpdateSection.vue';

/// The settings page, one section after another. Each section is a
/// component with its own `<h2>`; later parts of the app (SSH agent, socket,
/// extension, Windows Hello, updates) add theirs here.
export const sections: Component[] = [
	AgentSection,
	ServerSection,
	AutoLockSection,
	BiometricSection,
	IpcSection,
	McpSection,
	ExtensionSection,
	ColorModeCard,
	TraySection,
	UpdateSection,
];
