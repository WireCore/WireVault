import { expect, test } from 'vitest';
import {
	DESKTOP_AGENT as SERVER_DESKTOP,
	EXTENSION_AGENT as SERVER_AGENT,
} from '../../../../apps/server/src/lib/clientSession';
import {
	DESKTOP_AGENT,
	EXTENSION_AGENT,
	isDesktopAgent,
	isExtensionAgent,
} from './sessionApi';

test('the extension agent is the one the server gives extension sessions', () => {
	expect(EXTENSION_AGENT).toBe(SERVER_AGENT);
	expect(isExtensionAgent(`${SERVER_AGENT}; Mozilla/5.0`)).toBe(true);
	expect(isExtensionAgent('Mozilla/5.0')).toBe(false);
	expect(isExtensionAgent(null)).toBe(false);
});

test('the desktop agent is the one the server gives desktop sessions', () => {
	expect(DESKTOP_AGENT).toBe(SERVER_DESKTOP);
	expect(isDesktopAgent(`${SERVER_DESKTOP}; WireVault/0.1`)).toBe(true);
	expect(isDesktopAgent(`${SERVER_AGENT}; Mozilla/5.0`)).toBe(false);
	expect(isDesktopAgent(null)).toBe(false);
});
