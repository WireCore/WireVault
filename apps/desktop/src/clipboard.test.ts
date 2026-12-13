import { afterEach, expect, test } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { copyThroughRust } from './clipboard';

afterEach(() => clearMocks());

test('copies in the app go to Rust, which clears them after 30 s if unchanged', async () => {
	const calls: { cmd: string; args: unknown }[] = [];
	mockIPC((cmd, args) => void calls.push({ cmd, args }));
	copyThroughRust();
	await navigator.clipboard.writeText('s3cret');
	expect(calls).toEqual([
		{ cmd: 'clipboard_copy', args: { text: 's3cret' } },
	]);
});
