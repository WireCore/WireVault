import { expect, test } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { copyText } from '../utils/clipboard';

const tick = () => new Promise((done) => setTimeout(done, 5));

test('copies one after another: the one offscreen document is never shared by two writes', async () => {
	const steps: string[] = [];
	Object.assign(fakeBrowser, {
		offscreen: {
			createDocument: async () => {
				steps.push('open');
				await tick();
			},
			closeDocument: async () => {
				steps.push('close');
				await tick();
			},
		},
	});
	Object.assign(fakeBrowser.runtime, {
		sendMessage: async ({ text }: { text: string }) => {
			steps.push(`write ${text}`);
			await tick();
		},
	});
	await Promise.all([copyText('123456'), copyText('')]);
	expect(steps).toEqual([
		'open',
		'write 123456',
		'close',
		'open',
		'write ',
		'close',
	]);
	// A failed copy does not hold up the next.
	Object.assign(fakeBrowser.runtime, {
		sendMessage: async () => {
			throw new Error('no receiver');
		},
	});
	await expect(copyText('1')).rejects.toThrow('no receiver');
	await expect(copyText('2')).rejects.toThrow('no receiver');
});
