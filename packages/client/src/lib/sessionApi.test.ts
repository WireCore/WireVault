import { expect, test } from 'vitest';
import { EXTENSION_AGENT as SERVER_AGENT } from '../../../../apps/server/src/lib/extension';
import { EXTENSION_AGENT, isExtensionAgent } from './sessionApi';

test('the extension agent is the one the server gives extension sessions', () => {
	expect(EXTENSION_AGENT).toBe(SERVER_AGENT);
	expect(isExtensionAgent(`${SERVER_AGENT}; Mozilla/5.0`)).toBe(true);
	expect(isExtensionAgent('Mozilla/5.0')).toBe(false);
	expect(isExtensionAgent(null)).toBe(false);
});
