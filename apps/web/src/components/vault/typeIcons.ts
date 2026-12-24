import {
	Boxes,
	Braces,
	CreditCard,
	Database,
	FileBadge,
	FileText,
	IdCard,
	KeyRound,
	Server,
	ShieldCheck,
	Terminal,
	Wifi,
} from '@lucide/vue';
import type { Component } from 'vue';
import { iconOf } from '../types/templateIcons';

/// The tile icon of a built-in type (Typauswahl and the editor's header).
const TYPE_ICONS = new Map<string, Component>([
	['login', KeyRound],
	['note', FileText],
	['card', CreditCard],
	['identity', IdCard],
	['sshKey', Terminal],
	['apiCredential', Braces],
	['server', Server],
	['database', Database],
	['wifi', Wifi],
	['license', FileBadge],
	['certificate', ShieldCheck],
	['kubeconfig', Boxes],
]);

/// The icon of a built-in type, none for another type.
export const builtinIcon = (type: string) => TYPE_ICONS.get(type);

/// A custom type carries its template's icon.
export const typeIcon = (type: string, templateIcon?: string) =>
	TYPE_ICONS.get(type) ?? iconOf(templateIcon ?? '');
