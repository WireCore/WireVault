import { expect, test } from 'vitest';
import { call } from '../helpers/app';

/// `local` mode (the default) has none of WireCloud's routes; WireCloud mode
/// is in `wirecloudTool.int.test.ts`.

test('has no tool description', async () => {
	const response = await call('GET', '/.well-known/wirecloud-tool.json');
	expect(response.statusCode).toBe(404);
});

test('route is 404 in local mode', async () => {
	const response = await call('POST', '/wc/v1/events', {
		payload: { events: [] },
	});
	expect(response.statusCode).toBe(404);
});

test('the instance names the mode', async () => {
	const body = (await call('GET', '/api/v1/instance')).json();
	expect(body.authMode).toBe('local');
	expect(body).not.toHaveProperty('wirecloudUrl');
});
