import {
	Cloud,
	CreditCard,
	Database,
	FileText,
	Globe,
	Key,
	Lock,
	Mail,
	Server,
	Terminal,
	User,
	Wifi,
} from '@lucide/vue';
import type { Component } from 'vue';

/// The icons a template can carry: Lucide, the set WireLayer renders with.
/// The key is what the record stores (`[a-z0-9-]`, 1 to 32 characters).
export const TEMPLATE_ICONS = new Map<string, Component>([
	['key', Key],
	['lock', Lock],
	['server', Server],
	['database', Database],
	['globe', Globe],
	['cloud', Cloud],
	['terminal', Terminal],
	['wifi', Wifi],
	['mail', Mail],
	['user', User],
	['credit-card', CreditCard],
	['file-text', FileText],
]);

export const DEFAULT_ICON = 'key';

/// An icon a later client added is shown as the default one.
export const iconOf = (name: string) => TEMPLATE_ICONS.get(name) ?? Key;
